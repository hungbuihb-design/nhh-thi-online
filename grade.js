// Chấm điểm thi — máy chủ cloud (server/grade.js).
// Logic chấm GIỮ NGUYÊN như bản local (lib/lan-server.js — gradeQuestion /
// gradeSubmission) để điểm trên mạng và điểm trong lớp giống nhau từng câu:
//  - Trắc nghiệm: đúng 1, sai 0.
//  - Đúng–Sai: tỉ lệ Bộ GD theo số ý đúng: 1 ý 10%, 2 ý 25%, 3 ý 50%, 4 ý 100%.
//  - Trả lời ngắn: khớp sau chuẩn hóa (bỏ khoảng trắng, phẩy → chấm, không
//    phân biệt hoa/thường).
//  - Tự luận: không chấm tự động, chờ thầy chấm tay.
// Mỗi câu chia đều điểm thang 10 (trừ câu tự luận chờ chấm tay).
'use strict';

const TF_RATIO = { 0: 0, 1: 0.1, 2: 0.25, 3: 0.5, 4: 1 };

function normShortAnswer(s) {
  return String(s == null ? '' : s).trim().replace(/\s+/g, '').replace(',', '.').toLowerCase();
}

// Tách đáp án Đúng/Sai từ chuỗi dapAn dạng "a) Đúng; b) Sai; ..." -> ['Đúng','Sai',...]
function parseTfAnswer(dapAn) {
  const found = String(dapAn || '').match(/Đúng|đúng|Sai|sai/g) || [];
  return found.map((w) => /đúng/i.test(w) ? 'Đúng' : 'Sai');
}

function normTfValue(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (s === 'đúng' || s === 'dung' || s === 'd' || s === 'true' || s === '1') return 'Đúng';
  if (s === 'sai' || s === 's' || s === 'false' || s === '0') return 'Sai';
  return null;
}

function gradeQuestion(q, traLoi) {
  if (q.loai === 'multiple_choice') {
    const ok = String(traLoi || '').trim().toUpperCase() === String(q.dapAn || '').trim().toUpperCase();
    return { dung: ok, diem: ok ? 1 : 0, chiTiet: ok ? 'Đúng' : 'Sai', choChamTay: false };
  }
  if (q.loai === 'true_false') {
    const dapAn = parseTfAnswer(q.dapAn);
    const hs = Array.isArray(traLoi) ? traLoi.map(normTfValue) : [];
    let dung = 0;
    dapAn.forEach((d, i) => { if (hs[i] && hs[i] === d) dung++; });
    const ratio = TF_RATIO[dung] != null ? TF_RATIO[dung] : 0;
    return { dung: dung === dapAn.length, diem: ratio, chiTiet: `${dung}/${dapAn.length} ý đúng (${Math.round(ratio * 100)}% điểm câu)`, choChamTay: false };
  }
  if (q.loai === 'short_answer') {
    const ok = normShortAnswer(traLoi) !== '' && normShortAnswer(traLoi) === normShortAnswer(q.dapAn);
    return { dung: ok, diem: ok ? 1 : 0, chiTiet: ok ? 'Đúng' : 'Sai', choChamTay: false };
  }
  if (q.loai === 'essay') {
    return { dung: null, diem: null, chiTiet: 'Tự luận — chấm tay sau khi thu bài', choChamTay: true };
  }
  return { dung: false, diem: 0, chiTiet: 'Loại câu không nhận diện được', choChamTay: false };
}

// Chấm toàn bài: traLoi = { [questionId]: đáp án }.
function gradeSubmission(exam, traLoi) {
  const qs = exam.cauHoi || [];
  const diemMoiCau = qs.length ? 10 / qs.length : 0;
  let tong = 0;
  let choChamTay = 0;
  const chiTiet = qs.map((q) => {
    const g = gradeQuestion(q, traLoi ? traLoi[q.id] : undefined);
    if (g.diem == null) { choChamTay++; return { id: q.id, loai: q.loai, diem: null, chiTiet: g.chiTiet, choChamTay: true }; }
    tong += g.diem * diemMoiCau;
    return { id: q.id, loai: q.loai, diem: Math.round(g.diem * diemMoiCau * 100) / 100, chiTiet: g.chiTiet, choChamTay: false };
  });
  return {
    diemTuDong: Math.round(tong * 100) / 100,
    tongSoCau: qs.length,
    soCauChoChamTay: choChamTay,
    diemCuoiCung: choChamTay ? null : Math.round(tong * 100) / 100,
    chiTiet,
  };
}

// Điểm cuối của một bài nộp đã lưu: điểm tự động + điểm tự luận chấm tay.
function diemCuoiCung(sub) {
  if (!sub || !sub.ketQua) return null;
  if (sub.ketQua.soCauChoChamTay && sub.diemTuLuan == null) return null;
  const tl = sub.diemTuLuan == null ? 0 : Number(sub.diemTuLuan);
  return Math.round((sub.ketQua.diemTuDong + tl) * 100) / 100;
}

function xepLoai(diem) {
  if (diem == null) return 'Chưa có điểm';
  if (diem >= 8) return 'Giỏi';
  if (diem >= 6.5) return 'Khá';
  if (diem >= 5) return 'Trung bình';
  if (diem >= 3.5) return 'Yếu';
  return 'Kém';
}

module.exports = { gradeQuestion, gradeSubmission, parseTfAnswer, normShortAnswer, normTfValue, diemCuoiCung, xepLoai, TF_RATIO };
