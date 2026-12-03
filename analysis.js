// Phân tích bài nộp — máy chủ cloud (server/analysis.js).
// Logic GIỮ NGUYÊN như bản local (lib/online.js — analyzeSubmissions):
//  - Chính sách lần làm: first (đầu tiên) / best (cao nhất) / last (cuối cùng) / all.
//  - Độ khó = tỉ lệ điểm đạt; độ phân biệt = nhóm 27% điểm cao − nhóm 27% điểm thấp.
//  - Xếp loại thang 10: Giỏi ≥ 8 · Khá ≥ 6,5 · Trung bình ≥ 5 · Yếu ≥ 3,5 · Kém < 3,5.
// Bài nộp ở đây là object đã đọc từ DB (traLoi/ketQua là object, không phải chuỗi).
'use strict';

const { diemCuoiCung, xepLoai } = require('./grade');

function analyzeSubmissions(submissions, exams, attemptPolicy = 'first') {
  const byStudent = new Map();
  for (const s of submissions || []) {
    const key = `${s.sbd || ''}|${s.hoTen}`;
    if (!byStudent.has(key)) byStudent.set(key, []);
    byStudent.get(key).push(s);
  }
  const picked = [];
  for (const list of byStudent.values()) {
    const sorted = list.slice().sort((a, b) => String(a.thoiGianNop).localeCompare(String(b.thoiGianNop)));
    if (attemptPolicy === 'best') {
      picked.push(sorted.reduce((best, s) => (diemCuoiCung(s) ?? -1) > (diemCuoiCung(best) ?? -1) ? s : best));
    } else if (attemptPolicy === 'last') {
      picked.push(sorted[sorted.length - 1]);
    } else if (attemptPolicy === 'all') {
      picked.push(...sorted);
    } else {
      picked.push(sorted[0]); // 'first' mặc định
    }
  }

  const questionById = new Map();
  for (const e of exams || []) {
    for (const q of e.cauHoi || []) {
      questionById.set(q.id, { ...q, maDe: e.maDe, bai: q.bai || e.bai || '', chuong: q.chuong || '' });
    }
  }

  const perQuestion = new Map();
  const n27 = Math.max(1, Math.floor(picked.length * 0.27));
  const top27 = picked.slice().sort((a, b) => (diemCuoiCung(b) ?? 0) - (diemCuoiCung(a) ?? 0)).slice(0, n27);
  const bottom27 = picked.slice().sort((a, b) => (diemCuoiCung(a) ?? 0) - (diemCuoiCung(b) ?? 0)).slice(0, n27);
  const rateIn = (list, qid) => {
    const vals = list.map((s) => {
      const c = (s.ketQua.chiTiet || []).find((x) => x.id === qid);
      if (!c || c.diem == null) return null;
      return c.diem / (10 / (s.ketQua.tongSoCau || 1));
    }).filter((v) => v != null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  const countIn = (list, qid) => list.filter((s) => (s.ketQua.chiTiet || []).some((x) => x.id === qid)).length;
  for (const [qid, q] of questionById) {
    const r = rateIn(picked, qid);
    const rTop = rateIn(top27, qid);
    const rBot = rateIn(bottom27, qid);
    perQuestion.set(qid, {
      id: qid, noiDung: q.noiDung, loai: q.loai, mucDo: q.mucDo, bai: q.bai, chuong: q.chuong,
      soBaiLam: countIn(picked, qid),
      tiLeDung: r == null ? null : Math.round(r * 1000) / 1000,
      doKho: r == null ? null : Math.round(r * 1000) / 1000,
      doPhanBiet: rTop == null || rBot == null ? null : Math.round((rTop - rBot) * 1000) / 1000,
    });
  }

  const perTopic = new Map();
  for (const pq of perQuestion.values()) {
    const key = pq.bai || '(chưa gán bài)';
    if (!perTopic.has(key)) perTopic.set(key, { bai: key, chuong: pq.chuong, tiLes: [] });
    if (pq.tiLeDung != null) perTopic.get(key).tiLes.push(pq.tiLeDung);
  }
  const theoChuDe = [...perTopic.values()].map((t) => ({
    bai: t.bai, chuong: t.chuong, soCau: t.tiLes.length,
    tiLeDungTrungBinh: t.tiLes.length ? Math.round((t.tiLes.reduce((a, b) => a + b, 0) / t.tiLes.length) * 1000) / 1000 : null,
  }));

  const theoHocSinh = picked.map((s) => {
    const d = diemCuoiCung(s);
    return {
      hoTen: s.hoTen, sbd: s.sbd, maDe: s.maDe, thoiGianNop: s.thoiGianNop,
      diem: d, xepLoai: xepLoai(d),
      soCauChoChamTay: s.ketQua ? s.ketQua.soCauChoChamTay : 0,
    };
  }).sort((a, b) => (b.diem ?? -1) - (a.diem ?? -1));

  const diems = theoHocSinh.map((s) => s.diem).filter((d) => d != null);
  const phanLoai = { 'Giỏi': 0, 'Khá': 0, 'Trung bình': 0, 'Yếu': 0, 'Kém': 0, 'Chưa có điểm': 0 };
  for (const s of theoHocSinh) phanLoai[s.xepLoai] = (phanLoai[s.xepLoai] || 0) + 1;
  const tongQuan = {
    soBai: picked.length,
    soBaiChoChamTay: theoHocSinh.filter((s) => s.soCauChoChamTay > 0 && s.diem == null).length,
    diemTrungBinh: diems.length ? Math.round((diems.reduce((a, b) => a + b, 0) / diems.length) * 100) / 100 : null,
    diemCaoNhat: diems.length ? Math.max(...diems) : null,
    diemThapNhat: diems.length ? Math.min(...diems) : null,
    tiLeDat: diems.length ? Math.round((diems.filter((d) => d >= 5).length / diems.length) * 1000) / 1000 : null,
    phanLoai,
  };
  return {
    attemptPolicy,
    soBaiTinh: picked.length,
    soBaiNopGoc: (submissions || []).length,
    diemTrungBinh: tongQuan.diemTrungBinh,
    diemCaoNhat: tongQuan.diemCaoNhat,
    diemThapNhat: tongQuan.diemThapNhat,
    tongQuan,
    theoCau: [...perQuestion.values()],
    theoChuDe,
    theoHocSinh,
  };
}

function csvCell(v) { return `"${String(v == null ? '' : v).replace(/"/g, '""')}"`; }
function toCsv(head, rows) {
  return '\uFEFF' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}

// CSV bài nộp (mở được bằng Excel): 1 dòng / 1 bài nộp.
function exportSubmissionsCsv(submissions) {
  const head = ['Ho ten', 'SBD', 'Ma de', 'Thoi gian nop', 'Diem tu dong (thang 10)', 'Diem tu luan', 'Diem cuoi cung', 'So cau cho cham tay'];
  const rows = (submissions || []).map((s) => [
    s.hoTen, s.sbd || '', s.maDe, s.thoiGianNop,
    s.ketQua ? s.ketQua.diemTuDong : '',
    s.diemTuLuan == null ? '' : s.diemTuLuan,
    diemCuoiCung(s) == null ? '' : diemCuoiCung(s),
    s.ketQua ? s.ketQua.soCauChoChamTay : '',
  ]);
  return toCsv(head, rows);
}

module.exports = { analyzeSubmissions, exportSubmissionsCsv, xepLoai, diemCuoiCung };
