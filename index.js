// Máy chủ thi online trên mạng — App Ngân hàng Hóa học (server/index.js).
// Node http thuần, không framework. Dữ liệu thi nằm trong Postgres
// (DATABASE_URL — Neon / Supabase free tier); không có DATABASE_URL thì chạy
// bằng bộ nhớ (chỉ để thử local, tắt máy là mất dữ liệu).
//
// Host công khai của máy chủ (để in link ca thi): local thì http, trên
// Render thì https qua header x-forwarded-proto.
function publicHost(req) {
  const host = req.headers.host || 'localhost';
  const proto = /localhost|127\.0\.0\.1/.test(host) ? 'http' : (req.headers['x-forwarded-proto'] || 'https');
  return `${proto}://${host}`;
}
// Thầy: phát hành ca qua POST /api/admin/publish (kèm mã thầy), xem/xuất bài
// nộp + chấm tay tự luận ở /admin.
//
// GIỚI HẠN (đọc kỹ — giống bản local, xem DEPLOY-FREE-TIER.md):
//  - Định danh học sinh bằng họ tên + SBD tự khai, KHÔNG phải tài khoản thật.
//  - Không chống gian lận (không khóa tab, không giám sát màn hình).
//  - Mật khẩu ca thi chỉ là mật khẩu vào ca, không mã hóa đầu cuối.
//  - Gói miễn phí Render ngủ sau 15 phút không có lượt truy cập — mở link ca
//    thi trước giờ thi 1–2 phút để máy chủ tỉnh lại.
// Biến môi trường: DATABASE_URL (bắt buộc để thi thật), TEACHER_SECRET (bắt
// buộc — mã thầy để phát hành/xem bài nộp), PORT (Render tự cấp, mặc định 3000).
'use strict';

const http = require('http');
const crypto = require('crypto');
const { gradeSubmission, diemCuoiCung } = require('./grade');
const { analyzeSubmissions, exportSubmissionsCsv } = require('./analysis');
const { createStore, sessionStatus, timeGate, publicSession, sha256 } = require('./store');
const views = require('./views');

const PORT = Number(process.env.PORT || 3000);
const TEACHER_SECRET = process.env.TEACHER_SECRET || '';
const DATABASE_URL = process.env.DATABASE_URL || '';
// Giới hạn body cho endpoint phát hành: 25 MB (mặc định các API khác vẫn
// 2 MB). Ca thi kèm ảnh base64 bank v5 (THIET-KE.md D8, mỗi đề vài ảnh,
// ~50–200 KB/ảnh) nên body publish có thể vượt 2 MB; chỉ nới riêng
// endpoint này, không nới toàn bộ máy chủ.
const PUBLISH_MAX_BYTES = 25 * 1024 * 1024;

const store = createStore(DATABASE_URL || null);

// ---- Giới hạn lượt gọi chống spam: tối đa 30 lượt/phút/IP trên các API ca thi.
const rateMap = new Map(); // ip -> [timestamp...]
function rateLimited(ip) {
  const now = Date.now();
  const list = (rateMap.get(ip) || []).filter((t) => now - t < 60 * 1000);
  list.push(now);
  rateMap.set(ip, list);
  return list.length > 30;
}

// ---- Tiện ích HTTP ----
function send(res, code, body, type = 'text/html; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}
function sendJson(res, code, obj) {
  send(res, code, JSON.stringify(obj), 'application/json; charset=utf-8');
}

function readBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > maxBytes) { req.destroy(); reject(new Error(`Dữ liệu gửi lên quá lớn (tối đa ${Math.round(maxBytes / 1024 / 1024)} MB).`)); }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

async function readJsonBody(req, maxBytes) {
  const raw = await readBody(req, maxBytes);
  if (!raw.trim()) return {};
  const ct = String(req.headers['content-type'] || '');
  if (ct.includes('application/x-www-form-urlencoded')) {
    const qs = require('querystring');
    const parsed = qs.parse(raw);
    // Chấm tay theo từng câu qua form: diem dạng JSON chuỗi -> parse lại.
    if (typeof parsed.diem === 'string' && parsed.diem.trim().startsWith('{')) {
      try { parsed.diem = JSON.parse(parsed.diem); } catch (_) { /* giữ nguyên chuỗi */ }
    }
    if (typeof parsed.diem === 'string' && parsed.diem.trim() !== '' && !isNaN(Number(parsed.diem))) {
      parsed.diem = Number(parsed.diem);
    }
    return parsed;
  }
  return JSON.parse(raw);
}

function isFormPost(req) {
  return String(req.headers['content-type'] || '').includes('application/x-www-form-urlencoded');
}

// Sau khi thầy bấm nút trên trang quản trị (form POST): quay lại trang quản trị.
function redirectAdmin(res, secret, caId) {
  const loc = `/admin?secret=${encodeURIComponent(secret || '')}${caId ? `&ca=${encodeURIComponent(caId)}` : ''}`;
  res.writeHead(302, { Location: loc });
  res.end();
}

// So sánh mã thầy an toàn theo thời gian (tránh rò rỉ qua thời gian phản hồi).
function teacherOk(secret) {
  if (!TEACHER_SECRET) return false;
  const a = crypto.createHash('sha256').update(String(secret || ''), 'utf8').digest();
  const b = crypto.createHash('sha256').update(TEACHER_SECRET, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function adminSecret(req, url) {
  return req.headers['x-teacher-secret'] || url.searchParams.get('secret') || '';
}

// ---- Cấp mã bản quyền cho khách (dùng chung thuật toán với app: HMAC-SHA256
// (khóa LICENSE_SECRET, mã máy), lấy 20 ký tự hex đầu, nhóm thành NHH-…).
// Khóa đọc từ biến môi trường LICENSE_SECRET lúc gọi (không hardcode — repo
// server là PUBLIC). Chưa đặt biến thì trang cấp mã báo rõ, không crash.
function getLicenseSecret() {
  return process.env.LICENSE_SECRET || '';
}
function makeLicenseKey(machineCode, secret) {
  const h = crypto.createHmac('sha256', secret).update(machineCode, 'utf8').digest('hex').toUpperCase();
  const k = h.slice(0, 20);
  return `NHH-${k.slice(0, 4)}-${k.slice(4, 8)}-${k.slice(8, 12)}-${k.slice(12, 16)}-${k.slice(16, 20)}`;
}
// Chuẩn hóa mã máy khách nhập: bỏ khoảng trắng, viết hoa, chấp nhận cả dạng
// không có gạch nối. Trả về dạng XXXX-XXXX-XXXX-XXXX, hoặc null nếu sai định dạng.
// (Mã máy thật là 16 ký tự hex, nhưng vẫn chấp nhận chữ/số nói chung cho khớp
// với app — app không giới hạn định dạng khi kích hoạt, chỉ tính HMAC.)
function validateMachineCode(raw) {
  const clean = String(raw || '').trim().toUpperCase().replace(/[\s-]/g, '');
  if (!/^[0-9A-Z]{16}$/.test(clean)) return null;
  return `${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8, 12)}-${clean.slice(12, 16)}`;
}

// Kiểm tra mật khẩu ca thi (lưu dạng sha256 trong DB).
function sessionPasswordOk(session, password) {
  if (!session.passwordHash) return true;
  return sha256(password || '') === session.passwordHash;
}

// Học sinh đã nộp bài trong ca này chưa (để áp chính sách 'first': nộp 1 lần).
async function hasSubmitted(sessionId, hoTen, sbd) {
  const all = await store.listSubmissions(sessionId);
  return all.some((s) => s.hoTen === String(hoTen).trim() && (s.sbd || '') === String(sbd || '').trim());
}

function validateExams(exams) {
  if (!Array.isArray(exams) || exams.length === 0) throw new Error('Cần ít nhất 1 mã đề để phát hành ca thi.');
  for (const e of exams) {
    if (!e.maDe || !Array.isArray(e.cauHoi) || e.cauHoi.length === 0) {
      throw new Error(`Mã đề ${e.maDe || '(thiếu mã)'} không có câu hỏi.`);
    }
    for (const q of e.cauHoi) {
      if (!q.id || !q.loai || q.noiDung == null) throw new Error(`Mã đề ${e.maDe}: có câu thiếu id/loại/đề bài.`);
    }
  }
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://cloud');
  const ip = req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0].trim() : (req.socket.remoteAddress || 'unknown');

  // Trang chủ + kiểm tra sống.
  if (req.method === 'GET' && url.pathname === '/') {
    return send(res, 200, views.landingPage(publicHost(req)));
  }
  if (req.method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, { ok: true, store: store.kind, time: new Date().toISOString() });
  }

  // ---- Học sinh: trang vào ca thi ----
  const thiMatch = url.pathname.match(/^\/thi\/([A-Za-z0-9-]+)$/);
  if (req.method === 'GET' && thiMatch) {
    const session = await store.getSession(thiMatch[1]);
    if (!session) return send(res, 404, views.page('Không tìm thấy ca thi', '<p>Mã ca thi không đúng — thầy kiểm tra lại link ca thi.</p>'));
    const gate = timeGate(session);
    if (gate) return send(res, 403, views.page('Ca thi chưa mở / đã đóng', `<p>${views.esc(gate.message)}</p>`));
    return send(res, 200, views.examEntryPage(publicSession(session), ''));
  }

  // ---- Học sinh: vào ca (bốc mã đề) ----
  const vaoMatch = url.pathname.match(/^\/api\/ca\/([A-Za-z0-9-]+)\/vao$/);
  if (req.method === 'POST' && vaoMatch) {
    if (rateLimited(ip)) return sendJson(res, 429, { ok: false, error: 'Gửi quá nhiều lượt — đợi 1 phút rồi thử lại.' });
    try {
      const data = await readJsonBody(req);
      const session = await store.getSession(vaoMatch[1]);
      if (!session) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy ca thi.' });
      const gate = timeGate(session);
      if (gate) return sendJson(res, 403, { ok: false, error: gate.message });
      if (!sessionPasswordOk(session, data.password)) return sendJson(res, 403, { ok: false, error: 'Mật khẩu ca thi không đúng.' });
      const hoTen = String(data.hoTen || '').trim();
      if (!hoTen) return sendJson(res, 400, { ok: false, error: 'Chưa nhập họ tên.' });
      const sbd = String(data.sbd || '').trim();
      // Chính sách 'first': đã nộp rồi thì không vào làm lại.
      if (session.attemptPolicy === 'first' && await hasSubmitted(session.id, hoTen, sbd)) {
        return sendJson(res, 403, { ok: false, error: 'Em đã nộp bài rồi — ca thi này chỉ làm 1 lần.' });
      }
      const maDe = await store.assignCode(session.id, hoTen, sbd);
      const exam = (session.exams || []).find((e) => String(e.maDe) === String(maDe));
      if (!exam) return sendJson(res, 500, { ok: false, error: 'Ca thi chưa có mã đề.' });
      return sendJson(res, 200, { ok: true, maDe: String(maDe), exam: views.publicExam(exam) });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: 'Không đọc được dữ liệu gửi lên: ' + e.message });
    }
  }

  // ---- Học sinh: nộp bài ----
  const nopMatch = url.pathname.match(/^\/api\/ca\/([A-Za-z0-9-]+)\/nop$/);
  if (req.method === 'POST' && nopMatch) {
    if (rateLimited(ip)) return sendJson(res, 429, { ok: false, error: 'Gửi quá nhiều lượt — đợi 1 phút rồi thử lại.' });
    try {
      const data = await readJsonBody(req);
      const session = await store.getSession(nopMatch[1]);
      if (!session) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy ca thi.' });
      const gate = timeGate(session);
      if (gate) return sendJson(res, 403, { ok: false, error: gate.message });
      if (!sessionPasswordOk(session, data.password)) return sendJson(res, 403, { ok: false, error: 'Mật khẩu ca thi không đúng.' });
      const hoTen = String(data.hoTen || '').trim();
      if (!hoTen) return sendJson(res, 400, { ok: false, error: 'Chưa nhập họ tên.' });
      const sbd = String(data.sbd || '').trim();
      const exam = (session.exams || []).find((e) => String(e.maDe) === String(data.maDe));
      if (!exam) return sendJson(res, 400, { ok: false, error: 'Mã đề không đúng.' });
      // Bài nộp phải đúng mã đề đã bốc cho học sinh này (chống nộp hộ mã khác).
      const assigned = await store.assignCode(session.id, hoTen, sbd);
      if (String(assigned) !== String(data.maDe)) {
        return sendJson(res, 403, { ok: false, error: 'Mã đề không khớp với mã đã bốc cho em — vào lại link ca thi để làm bài.' });
      }
      if (session.attemptPolicy === 'first' && await hasSubmitted(session.id, hoTen, sbd)) {
        return sendJson(res, 403, { ok: false, error: 'Em đã nộp bài rồi — ca thi này chỉ làm 1 lần.' });
      }
      const ketQua = gradeSubmission(exam, data.traLoi || {});
      const sub = await store.saveSubmission({
        sessionId: session.id, hoTen, sbd, maDe: String(data.maDe),
        traLoi: data.traLoi || {}, ketQua, diemTuLuan: null, diemTuLuanChiTiet: null,
      });
      const ketQuaUrl = `/api/ca/${session.id}/ket-qua?id=${encodeURIComponent(sub.id)}&sbd=${encodeURIComponent(sbd)}`;
      if (session.hienDapAn === 'sau-dong') {
        return sendJson(res, 200, {
          ok: true, id: sub.id, hienDiem: false, ketQuaUrl,
          message: 'Đã nộp bài. Điểm sẽ hiện sau khi ca thi đóng — mở lại link này sau khi thầy đóng ca để xem điểm.',
        });
      }
      return sendJson(res, 200, {
        ok: true, id: sub.id, hienDiem: true, ketQuaUrl,
        diemTuDong: ketQua.diemTuDong, diemCuoiCung: ketQua.diemCuoiCung,
        choChamTay: ketQua.soCauChoChamTay, chiTiet: ketQua.chiTiet,
        message: ketQua.soCauChoChamTay
          ? `Đã nộp bài. Điểm tự động (chưa gồm tự luận): ${ketQua.diemTuDong}/10. Còn ${ketQua.soCauChoChamTay} câu tự luận chờ thầy chấm tay.`
          : `Đã nộp bài. Điểm của em: ${ketQua.diemTuDong}/10.`,
      });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: 'Bài nộp không đọc được: ' + e.message });
    }
  }

  // ---- Học sinh: xem điểm ----
  const kqMatch = url.pathname.match(/^\/api\/ca\/([A-Za-z0-9-]+)\/ket-qua$/);
  if (req.method === 'GET' && kqMatch) {
    const session = await store.getSession(kqMatch[1]);
    if (!session) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy ca thi.' });
    const sub = await store.getSubmission(url.searchParams.get('id') || '');
    if (!sub || sub.sessionId !== session.id) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy bài nộp.' });
    const reveal = session.hienDapAn === 'ngay' || sessionStatus(session) !== 'open';
    if (!reveal) return sendJson(res, 200, { ok: false, hienDiem: false, error: 'Chưa tới lúc hiện đáp án — điểm sẽ hiện sau khi ca thi đóng.' });
    return sendJson(res, 200, {
      ok: true, hienDiem: true, hoTen: sub.hoTen, sbd: sub.sbd, maDe: sub.maDe,
      diemTuDong: sub.ketQua.diemTuDong, diemTuLuan: sub.diemTuLuan,
      diemCuoiCung: diemCuoiCung(sub), choChamTay: sub.ketQua.soCauChoChamTay,
      chiTiet: sub.ketQua.chiTiet,
    });
  }

  // ---- Thầy: trang quản trị ----
  if (req.method === 'GET' && url.pathname === '/admin') {
    if (!teacherOk(adminSecret(req, url))) return send(res, 401, views.page('Cần mã thầy', '<p>Mở trang quản trị bằng link có mã thầy, vd <code>/admin?secret=...</code> — mã thầy là TEACHER_SECRET đã đặt trên máy chủ.</p>'));
    const sessions = await store.listSessions();
    const caId = url.searchParams.get('ca') || '';
    let detail = null;
    if (caId) {
      const session = await store.getSession(caId);
      if (session) {
        detail = {
          session: publicSession(session),
          submissions: await store.listSubmissions(caId),
        };
      }
    }
    // Link (trong URL) dùng mã đã mã hóa URL; ô ẩn trong form dùng mã gốc (thoát HTML) —
    // tránh mã hóa 2 lần khiến form gửi mã sai và bị từ chối 'Mã thầy không đúng'.
    const secret = adminSecret(req, url);
    const html = views.adminPage(sessions, detail)
      .replaceAll('SECRET_URL', encodeURIComponent(secret))
      .replaceAll('SECRET_RAW', views.esc(secret));
    return send(res, 200, html);
  }

  // ---- Thầy: cấp mã bản quyền cho khách ----
  // GET /admin/cap-ma: form nhập mã máy. POST: sinh mã NHH-… và hiện để copy.
  // Cả 2 đều cần mã thầy; khóa bản quyền đọc từ biến LICENSE_SECRET.
  function renderLicensePage(res, req, url, opts) {
    const secret = adminSecret(req, url);
    const html = views.licensePage(opts)
      .replaceAll('SECRET_URL', encodeURIComponent(secret))
      .replaceAll('SECRET_RAW', views.esc(secret));
    return send(res, 200, html);
  }
  if (req.method === 'GET' && url.pathname === '/admin/cap-ma') {
    if (!teacherOk(adminSecret(req, url))) return send(res, 401, views.page('Cần mã thầy', '<p>Mở trang quản trị bằng link có mã thầy, vd <code>/admin?secret=<redacted></code> — mã thầy là TEACHER_SECRET đã đặt trên máy chủ.</p>'));
    return renderLicensePage(res, req, url, { configured: !!getLicenseSecret() });
  }
  if (req.method === 'POST' && url.pathname === '/admin/cap-ma') {
    try {
      const data = await readJsonBody(req);
      const secret = data.secret || adminSecret(req, url);
      if (!teacherOk(secret)) return sendJson(res, 401, { ok: false, error: 'Mã thầy không đúng.' });
      const configured = !!getLicenseSecret();
      const machineCode = validateMachineCode(data.machineCode);
      if (!configured) return renderLicensePage(res, req, url, { configured: false, machineCode: String(data.machineCode || ''), error: 'Chưa đặt LICENSE_SECRET trên máy chủ — thầy thêm biến này trên Render rồi thử lại.' });
      if (!machineCode) return renderLicensePage(res, req, url, { configured: true, machineCode: String(data.machineCode || ''), error: 'Mã máy không đúng định dạng. Mã máy có dạng XXXX-XXXX-XXXX-XXXX (16 ký tự chữ/số), xem trong app của khách ở Cài đặt → Bản quyền.' });
      const licenseKey = makeLicenseKey(machineCode, getLicenseSecret());
      return renderLicensePage(res, req, url, { configured: true, machineCode, licenseKey });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  // ---- Thầy: phát hành ca thi ----
  // Body cho phép tới 25 MB (PUBLISH_MAX_BYTES) vì ca thi có thể kèm ảnh
  // base64 bank v5 (xem readBody/readJsonBody). Các API khác vẫn giữ 2 MB.
  if (req.method === 'POST' && url.pathname === '/api/admin/publish') {
    if (!teacherOk(adminSecret(req, url))) return sendJson(res, 401, { ok: false, error: 'Mã thầy không đúng.' });
    try {
      const data = await readJsonBody(req, PUBLISH_MAX_BYTES);
      validateExams(data.exams);
      const session = await store.createSession({
        tenCa: String(data.tenCa || 'Ca thi online'),
        password: data.password ? String(data.password) : '',
        moLuc: data.moLuc || null, dongLuc: data.dongLuc || null,
        hienDapAn: data.hienDapAn || 'ngay',
        attemptPolicy: data.attemptPolicy || 'first',
        exams: data.exams,
      });
      const host = publicHost(req);
      return sendJson(res, 200, {
        ok: true, sessionId: session.id, maCa: session.id,
        url: `${host}/thi/${session.id}`,
        maDe: (session.exams || []).map((e) => String(e.maDe)),
      });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  // ---- Thầy: danh sách ca / bài nộp / phân tích ----
  if (req.method === 'GET' && url.pathname === '/api/admin/sessions') {
    if (!teacherOk(adminSecret(req, url))) return sendJson(res, 401, { ok: false, error: 'Mã thầy không đúng.' });
    return sendJson(res, 200, { ok: true, sessions: await store.listSessions() });
  }
  const adminSubsMatch = url.pathname.match(/^\/api\/admin\/sessions\/([A-Za-z0-9-]+)\/submissions$/);
  if (req.method === 'GET' && adminSubsMatch) {
    if (!teacherOk(adminSecret(req, url))) return sendJson(res, 401, { ok: false, error: 'Mã thầy không đúng.' });
    const session = await store.getSession(adminSubsMatch[1]);
    if (!session) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy ca thi.' });
    return sendJson(res, 200, { ok: true, submissions: await store.listSubmissions(session.id) });
  }
  // ---- Thầy: TẤT CẢ bài nộp của mọi ca (để app nhập điểm về sổ điểm) ----
  // GET /api/admin/all-submissions — cần mã thầy (header X-Teacher-Secret
  // hoặc ?secret=...). Trả JSON gọn, mỗi bài chỉ gồm: ca thi, tên, SBD,
  // mã đề, điểm cuối (đã gồm tự luận chấm tay; null nếu còn chờ chấm tay),
  // thời gian nộp. KHÔNG trả đáp án chi tiết / lời giải.
  if (req.method === 'GET' && url.pathname === '/api/admin/all-submissions') {
    if (!teacherOk(adminSecret(req, url))) return sendJson(res, 401, { ok: false, error: 'Mã thầy không đúng.' });
    const sessions = await store.listSessions();
    const submissions = [];
    for (const s of sessions) {
      const list = await store.listSubmissions(s.id);
      for (const sub of list) {
        submissions.push({
          sessionId: s.id, tenCa: s.tenCa, id: sub.id, hoTen: sub.hoTen, sbd: sub.sbd,
          maDe: sub.maDe, diem: diemCuoiCung(sub),
          choChamTay: sub.ketQua ? (sub.ketQua.soCauChoChamTay || 0) : 0,
          thoiGianNop: sub.thoiGianNop,
        });
      }
    }
    return sendJson(res, 200, {
      ok: true,
      sessions: sessions.map((s) => ({ id: s.id, tenCa: s.tenCa, createdAt: s.createdAt, locked: s.locked })),
      submissions,
    });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/phan-tich') {
    if (!teacherOk(adminSecret(req, url))) return sendJson(res, 401, { ok: false, error: 'Mã thầy không đúng.' });
    const session = await store.getSession(url.searchParams.get('ca') || '');
    if (!session) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy ca thi.' });
    const policy = url.searchParams.get('attemptPolicy') || session.attemptPolicy || 'first';
    const analysis = analyzeSubmissions(await store.listSubmissions(session.id), session.exams, policy);
    return sendJson(res, 200, { ok: true, analysis });
  }
  if (req.method === 'GET' && url.pathname === '/api/admin/xuat-csv') {
    if (!teacherOk(adminSecret(req, url))) return sendJson(res, 401, { ok: false, error: 'Mã thầy không đúng.' });
    const session = await store.getSession(url.searchParams.get('ca') || '');
    if (!session) return sendJson(res, 404, { ok: false, error: 'Không tìm thấy ca thi.' });
    const csv = exportSubmissionsCsv(await store.listSubmissions(session.id));
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="bai-nop-${session.id}.csv"` });
    return res.end(csv);
  }

  // ---- Thầy: chấm tay tự luận ----
  if (req.method === 'POST' && url.pathname === '/api/admin/cham-tay') {
    try {
      const data = await readJsonBody(req);
      const secret = data.secret || adminSecret(req, url);
      if (!teacherOk(secret)) return sendJson(res, 401, { ok: false, error: 'Mã thầy không đúng.' });
      const result = await store.setEssayScore(data.submissionId, data.diem);
      if (isFormPost(req)) {
        const sub = await store.getSubmission(data.submissionId);
        return redirectAdmin(res, secret, sub ? sub.sessionId : '');
      }
      return sendJson(res, 200, { ok: true, ...result });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  // ---- Thầy: đóng ca ----
  if (req.method === 'POST' && url.pathname === '/api/admin/dong-ca') {
    try {
      const data = await readJsonBody(req);
      const secret = data.secret || adminSecret(req, url);
      if (!teacherOk(secret)) return sendJson(res, 401, { ok: false, error: 'Mã thầy không đúng.' });
      const session = await store.closeSession(data.ca || data.sessionId);
      if (isFormPost(req)) return redirectAdmin(res, secret, session.id);
      return sendJson(res, 200, { ok: true, session });
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: e.message });
    }
  }

  return send(res, 404, views.page('Không tìm thấy', '<p>Đường dẫn không đúng.</p>'));
}

async function startServer(port) {
  await store.init();
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      console.error('[server]', e);
      try { sendJson(res, 500, { ok: false, error: 'Lỗi máy chủ, thử lại sau.' }); } catch (_) { /* đã gửi rồi */ }
    });
  });
  await new Promise((resolve) => server.listen(port, '0.0.0.0', resolve));
  return server;
}

async function main() {
  if (!TEACHER_SECRET) {
    console.error('[CẢNH BÁO] Chưa đặt TEACHER_SECRET — mọi API quản trị sẽ từ chối. Đặt biến môi trường TEACHER_SECRET rồi chạy lại.');
  }
  if (!getLicenseSecret()) {
    console.error('[CẢNH BÁO] Chưa đặt LICENSE_SECRET — trang Cấp mã bản quyền (/admin/cap-ma) sẽ báo chưa đặt. Thêm biến LICENSE_SECRET trên Render (khóa thật trong file LICENSE-SECRET-THAY.txt) rồi deploy lại.');
  }
  if (!DATABASE_URL) {
    console.error('[CẢNH BÁO] Chưa đặt DATABASE_URL — máy chủ chạy bằng bộ nhớ, tắt máy là mất dữ liệu. Chỉ dùng để thử local.');
  }
  const server = await startServer(PORT);
  console.log(`[server] Thi online trên mạng đang chạy ở cổng ${PORT} (store: ${store.kind}).`);
  return server;
}

if (require.main === module) main();

module.exports = { handle, store, startServer, sessionStatus, timeGate, makeLicenseKey, validateMachineCode, getLicenseSecret, PUBLISH_MAX_BYTES };
