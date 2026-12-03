// Lớp lưu trữ thi online trên mạng — server/store.js.
// Hai bản cài đặt cùng 1 giao diện:
//  - PostgresStore: dùng khi có DATABASE_URL (Neon / Supabase free tier).
//    Mọi dữ liệu thi nằm trong Postgres, máy chủ web không giữ file gì.
//  - MemoryStore: dùng khi không có DATABASE_URL (chạy thử local, kiểm thử
//    tự động). Dữ liệu mất khi tắt máy chủ — CHỈ dùng để thử, không thi thật.
// Chọn bằng biến môi trường: DATABASE_URL có -> Postgres, không có -> bộ nhớ.
// Không động vào code thi LAN local (lib/lan-server.js, lib/online.js).
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SCHEMA_SQL = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');

function sha256(s) {
  return crypto.createHash('sha256').update(String(s == null ? '' : s), 'utf8').digest('hex');
}

function randomCode(n) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // bỏ I, O, 0, 1 cho dễ đọc
  let s = '';
  const buf = crypto.randomBytes(n);
  for (let i = 0; i < n; i++) s += chars[buf[i] % chars.length];
  return s;
}

function newSessionId() { return `CA-${randomCode(6)}`; }
function newSubmissionId() { return crypto.randomUUID ? crypto.randomUUID() : `SUB-${randomCode(12)}`; }

// Trạng thái ca thi: 'open' | 'not-yet' | 'ended' | 'closed' (giống bản local).
function sessionStatus(session, now = new Date()) {
  if (!session) return 'closed';
  if (session.locked || session.closedAt) return 'closed';
  const t = now instanceof Date ? now : new Date(now);
  if (session.moLuc && t < new Date(session.moLuc)) return 'not-yet';
  if (session.dongLuc && t > new Date(session.dongLuc)) return 'ended';
  return 'open';
}

// null = đang mở, còn không trả { status, message } để chặn vào/nộp bài.
function timeGate(session, now) {
  const st = sessionStatus(session, now);
  if (st === 'not-yet') return { status: st, message: `Ca thi chưa mở (mở lúc ${session.moLuc}).` };
  if (st === 'ended') return { status: st, message: 'Ca thi đã đóng (quá giờ đóng ca) — không nộp bài được nữa.' };
  if (st === 'closed') return { status: st, message: 'Ca thi đã đóng — không nộp bài được nữa.' };
  return null;
}

// Chuẩn hóa 1 ca thi đọc từ DB/bộ nhớ về dạng JS thống nhất.
function normSession(row) {
  if (!row) return null;
  return {
    id: row.id,
    tenCa: row.ten_ca != null ? row.ten_ca : row.tenCa,
    passwordHash: row.password_hash != null ? row.password_hash : (row.passwordHash || ''),
    moLuc: row.mo_luc != null ? row.mo_luc : (row.moLuc || null),
    dongLuc: row.dong_luc != null ? row.dong_luc : (row.dongLuc || null),
    hienDapAn: row.hien_dap_an || row.hienDapAn || 'ngay',
    attemptPolicy: row.attempt_policy || row.attemptPolicy || 'first',
    locked: row.locked === true || row.locked === 1 || row.locked === 't',
    createdAt: row.created_at || row.createdAt || null,
    closedAt: row.closed_at || row.closedAt || null,
  };
}

function publicSession(session) {
  if (!session) return null;
  const { passwordHash, ...rest } = session;
  return { ...rest, coMatKhau: !!passwordHash, trangThai: sessionStatus(session) };
}

function normExam(row) {
  if (!row) return null;
  return {
    maDe: String(row.ma_de != null ? row.ma_de : row.maDe),
    tenDe: row.ten_de != null ? row.ten_de : (row.tenDe || ''),
    thoiGianPhut: row.thoi_gian_phut != null ? row.thoi_gian_phut : (row.thoiGianPhut || null),
    cauHoi: typeof row.cau_hoi === 'string' ? JSON.parse(row.cau_hoi) : (row.cauHoi || []),
  };
}

function normSubmission(row) {
  if (!row) return null;
  const parse = (v, dflt) => {
    if (v == null) return dflt;
    if (typeof v === 'string') { try { return JSON.parse(v); } catch (_) { return dflt; } }
    return v;
  };
  return {
    id: row.id,
    sessionId: row.session_id || row.sessionId,
    hoTen: row.ho_ten != null ? row.ho_ten : row.hoTen,
    sbd: row.sbd || '',
    maDe: String(row.ma_de != null ? row.ma_de : row.maDe),
    thoiGianNop: row.thoi_gian_nop != null ? row.thoi_gian_nop : row.thoiGianNop,
    traLoi: parse(row.tra_loi != null ? row.tra_loi : row.traLoi, {}),
    ketQua: parse(row.ket_qua != null ? row.ket_qua : row.ketQua, {}),
    diemTuLuan: row.diem_tu_luan != null ? Number(row.diem_tu_luan) : (row.diemTuLuan != null ? row.diemTuLuan : null),
    diemTuLuanChiTiet: parse(row.diem_tu_luan_chi_tiet != null ? row.diem_tu_luan_chi_tiet : row.diemTuLuanChiTiet, null),
  };
}

// ---- Postgres ----
class PostgresStore {
  constructor(databaseUrl, pgModule) {
    // pgModule cho phép chích pg-mem khi kiểm thử (newDb().adapters.createPg()).
    const pg = pgModule || require('pg');
    this.pool = new pg.Pool({ connectionString: databaseUrl, max: 5, ssl: { rejectUnauthorized: false } });
    this.kind = 'postgres';
  }

  async init() {
    await this.pool.query(SCHEMA_SQL);
    return { ok: true, kind: 'postgres' };
  }

  async close() { await this.pool.end(); }

  async createSession({ tenCa, password, moLuc, dongLuc, hienDapAn, attemptPolicy, exams }) {
    const id = newSessionId();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        'INSERT INTO sessions (id, ten_ca, password_hash, mo_luc, dong_luc, hien_dap_an, attempt_policy) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [id, tenCa, password ? sha256(password) : '', moLuc || null, dongLuc || null,
          hienDapAn === 'sau-dong' ? 'sau-dong' : 'ngay',
          ['first', 'best', 'last', 'all'].includes(attemptPolicy) ? attemptPolicy : 'first']);
      for (const e of exams) {
        await client.query(
          'INSERT INTO exams (session_id, ma_de, ten_de, thoi_gian_phut, cau_hoi) VALUES ($1,$2,$3,$4,$5)',
          [id, String(e.maDe), e.tenDe || '', e.thoiGianPhut || null, JSON.stringify(e.cauHoi || [])]);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    return this.getSession(id);
  }

  async getSession(id) {
    const r = await this.pool.query('SELECT * FROM sessions WHERE id = $1', [id]);
    if (!r.rows.length) return null;
    const session = normSession(r.rows[0]);
    const e = await this.pool.query('SELECT * FROM exams WHERE session_id = $1 ORDER BY ma_de', [id]);
    session.exams = e.rows.map(normExam);
    return session;
  }

  async listSessions() {
    const r = await this.pool.query('SELECT * FROM sessions ORDER BY created_at DESC');
    return r.rows.map((row) => publicSession(normSession(row)));
  }

  async closeSession(id) {
    const r = await this.pool.query(
      'UPDATE sessions SET locked = TRUE, closed_at = NOW() WHERE id = $1 RETURNING *', [id]);
    if (!r.rows.length) throw new Error('Không tìm thấy ca thi: ' + id);
    return publicSession(normSession(r.rows[0]));
  }

  // Bốc mã đề ổn định cho 1 học sinh trong 1 ca: lần đầu bốc ngẫu nhiên,
  // các lần sau trả đúng mã đã bốc (vào lại vẫn đúng mã cũ).
  async assignCode(sessionId, hoTen, sbd) {
    const name = String(hoTen).trim();
    const code = String(sbd || '').trim();
    const found = await this.pool.query(
      'SELECT ma_de FROM assignments WHERE session_id = $1 AND ho_ten = $2 AND sbd = $3',
      [sessionId, name, code]);
    if (found.rows.length) return String(found.rows[0].ma_de);
    const e = await this.pool.query('SELECT ma_de FROM exams WHERE session_id = $1 ORDER BY ma_de', [sessionId]);
    if (!e.rows.length) throw new Error('Ca thi chưa có mã đề nào.');
    const picked = e.rows[Math.floor(Math.random() * e.rows.length)].ma_de;
    try {
      await this.pool.query(
        'INSERT INTO assignments (session_id, ho_ten, sbd, ma_de) VALUES ($1,$2,$3,$4)',
        [sessionId, name, code, String(picked)]);
    } catch (err) {
      // Đụng đồng thời với 1 lần bốc khác: lấy mã đã ghi.
      if (String(err.code) !== '23505') throw err;
      const again = await this.pool.query(
        'SELECT ma_de FROM assignments WHERE session_id = $1 AND ho_ten = $2 AND sbd = $3',
        [sessionId, name, code]);
      if (again.rows.length) return String(again.rows[0].ma_de);
      throw err;
    }
    return String(picked);
  }

  async saveSubmission(sub) {
    const id = sub.id || newSubmissionId();
    const now = new Date().toISOString();
    await this.pool.query(
      `INSERT INTO submissions (id, session_id, ho_ten, sbd, ma_de, thoi_gian_nop, tra_loi, ket_qua, diem_tu_luan, diem_tu_luan_chi_tiet)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [id, sub.sessionId, sub.hoTen, sub.sbd || '', String(sub.maDe), sub.thoiGianNop || now,
        JSON.stringify(sub.traLoi || {}), JSON.stringify(sub.ketQua || {}),
        sub.diemTuLuan == null ? null : sub.diemTuLuan,
        sub.diemTuLuanChiTiet == null ? null : JSON.stringify(sub.diemTuLuanChiTiet)]);
    return this.getSubmission(id);
  }

  async listSubmissions(sessionId) {
    const r = await this.pool.query(
      'SELECT * FROM submissions WHERE session_id = $1 ORDER BY thoi_gian_nop ASC', [sessionId]);
    return r.rows.map(normSubmission);
  }

  async getSubmission(id) {
    const r = await this.pool.query('SELECT * FROM submissions WHERE id = $1', [id]);
    if (!r.rows.length) return null;
    return normSubmission(r.rows[0]);
  }

  async deleteSubmission(id) {
    const r = await this.pool.query('DELETE FROM submissions WHERE id = $1 RETURNING id', [id]);
    if (!r.rows.length) throw new Error('Không tìm thấy bài nộp: ' + id);
    return { ok: true };
  }

  async setEssayScore(id, diem) {
    const sub = await this.getSubmission(id);
    if (!sub) throw new Error('Không tìm thấy bài nộp: ' + id);
    const graded = applyEssayScore(sub, diem);
    await this.pool.query(
      'UPDATE submissions SET diem_tu_luan = $1, diem_tu_luan_chi_tiet = $2 WHERE id = $3',
      [graded.diemTuLuan, graded.diemTuLuanChiTiet == null ? null : JSON.stringify(graded.diemTuLuanChiTiet), id]);
    return { ok: true, ...graded, submission: await this.getSubmission(id) };
  }
}

// ---- Bộ nhớ (thử local / kiểm thử tự động) ----
class MemoryStore {
  constructor() {
    this.sessions = new Map(); // id -> session (đã norm, có exams)
    this.assignments = new Map(); // `${sessionId}|${hoTen}|${sbd}` -> maDe
    this.submissions = new Map(); // id -> submission
    this.kind = 'memory';
  }

  async init() { return { ok: true, kind: 'memory' }; }
  async close() { return { ok: true }; }

  async createSession({ tenCa, password, moLuc, dongLuc, hienDapAn, attemptPolicy, exams }) {
    const id = newSessionId();
    const session = normSession({
      id, tenCa,
      passwordHash: password ? sha256(password) : '',
      moLuc: moLuc || null, dongLuc: dongLuc || null,
      hienDapAn: hienDapAn === 'sau-dong' ? 'sau-dong' : 'ngay',
      attemptPolicy: ['first', 'best', 'last', 'all'].includes(attemptPolicy) ? attemptPolicy : 'first',
      locked: false, createdAt: new Date().toISOString(), closedAt: null,
    });
    session.exams = (exams || []).map((e) => ({
      maDe: String(e.maDe), tenDe: e.tenDe || '', thoiGianPhut: e.thoiGianPhut || null,
      cauHoi: e.cauHoi || [],
    }));
    this.sessions.set(id, session);
    return this.getSession(id);
  }

  async getSession(id) {
    const s = this.sessions.get(id);
    if (!s) return null;
    return JSON.parse(JSON.stringify(s));
  }

  async listSessions() {
    return [...this.sessions.values()]
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .map((s) => publicSession(JSON.parse(JSON.stringify(s))));
  }

  async closeSession(id) {
    const s = this.sessions.get(id);
    if (!s) throw new Error('Không tìm thấy ca thi: ' + id);
    s.locked = true;
    s.closedAt = new Date().toISOString();
    return publicSession(JSON.parse(JSON.stringify(s)));
  }

  async assignCode(sessionId, hoTen, sbd) {
    const name = String(hoTen).trim();
    const code = String(sbd || '').trim();
    const key = `${sessionId}|${name}|${code}`;
    if (this.assignments.has(key)) return this.assignments.get(key);
    const s = this.sessions.get(sessionId);
    if (!s || !s.exams.length) throw new Error('Ca thi chưa có mã đề nào.');
    const picked = String(s.exams[Math.floor(Math.random() * s.exams.length)].maDe);
    this.assignments.set(key, picked);
    return picked;
  }

  async saveSubmission(sub) {
    const id = sub.id || newSubmissionId();
    const saved = normSubmission({
      ...sub, id, thoiGianNop: sub.thoiGianNop || new Date().toISOString(),
    });
    this.submissions.set(id, JSON.parse(JSON.stringify(saved)));
    return this.getSubmission(id);
  }

  async listSubmissions(sessionId) {
    return [...this.submissions.values()]
      .filter((s) => s.sessionId === sessionId)
      .sort((a, b) => String(a.thoiGianNop).localeCompare(String(b.thoiGianNop)))
      .map((s) => JSON.parse(JSON.stringify(s)));
  }

  async getSubmission(id) {
    const s = this.submissions.get(id);
    return s ? JSON.parse(JSON.stringify(s)) : null;
  }

  async deleteSubmission(id) {
    if (!this.submissions.has(id)) throw new Error('Không tìm thấy bài nộp: ' + id);
    this.submissions.delete(id);
    return { ok: true };
  }

  async setEssayScore(id, diem) {
    const sub = await this.getSubmission(id);
    if (!sub) throw new Error('Không tìm thấy bài nộp: ' + id);
    const graded = applyEssayScore(sub, diem);
    sub.diemTuLuan = graded.diemTuLuan;
    sub.diemTuLuanChiTiet = graded.diemTuLuanChiTiet;
    this.submissions.set(id, sub);
    return { ok: true, ...graded, submission: await this.getSubmission(id) };
  }
}

// Chấm tay tự luận — cùng quy tắc bản local (lib/lan-server.js setEssayScore):
// điểm mỗi câu tự luận tối đa 10/tổng số câu; tổng tối đa = số câu tự luận ×
// 10/tổng số câu. diem là số (tổng) hoặc object { mã câu: điểm }.
function applyEssayScore(sub, diem) {
  const qs = (sub.ketQua.chiTiet || []).filter((c) => c.choChamTay);
  if (!qs.length) throw new Error('Bài này không có câu tự luận chờ chấm tay.');
  const diemMoiCau = 10 / (sub.ketQua.tongSoCau || 1);
  const maxTong = Math.round(qs.length * diemMoiCau * 100) / 100;
  let chiTiet = null;
  let tong = 0;
  if (typeof diem === 'number') {
    tong = Number(diem) || 0;
    if (tong < 0 || tong > maxTong + 1e-9) throw new Error(`Điểm tự luận phải từ 0 đến ${maxTong} (tối đa ${qs.length} câu × ${Math.round(diemMoiCau * 100) / 100} điểm).`);
  } else if (diem && typeof diem === 'object') {
    if (diem.tong != null && Object.keys(diem).length === 1) {
      tong = Number(diem.tong) || 0;
      if (tong < 0 || tong > maxTong + 1e-9) throw new Error(`Điểm tự luận phải từ 0 đến ${maxTong}.`);
    } else {
      chiTiet = {};
      for (const [qid, v] of Object.entries(diem)) {
        if (!qs.some((c) => c.id === qid)) throw new Error(`Câu ${qid} không phải câu tự luận của bài này.`);
        const n = Number(v);
        if (!Number.isFinite(n) || n < 0 || n > diemMoiCau + 1e-9) throw new Error(`Điểm câu ${qid} phải từ 0 đến ${Math.round(diemMoiCau * 100) / 100}.`);
        chiTiet[qid] = n;
        tong += n;
      }
      tong = Math.round(tong * 100) / 100;
    }
  } else {
    throw new Error('Điểm tự luận phải là số (tổng) hoặc object { mã câu: điểm }.');
  }
  return { diemTuLuan: tong, diemTuLuanChiTiet: chiTiet };
}

function createStore(databaseUrl, pgModule) {
  if (databaseUrl) return new PostgresStore(databaseUrl, pgModule);
  return new MemoryStore();
}

module.exports = {
  createStore, PostgresStore, MemoryStore, sessionStatus, timeGate,
  publicSession, normSession, normExam, normSubmission, sha256, newSessionId,
  applyEssayScore, SCHEMA_SQL,
};
