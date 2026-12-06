// Phát hành ca thi lên máy chủ cloud — server/tools/publish.js.
// Cách dùng:
//   CLOUD_URL=https://nhh-thi-online.onrender.com TEACHER_SECRET=<mã thầy> \
//     node tools/publish.js tools/sample-exam.json
// File JSON: { tenCa, password, moLuc, dongLuc, hienDapAn, attemptPolicy, exams }
// (exams: [{ maDe, tenDe, thoiGianPhut, cauHoi: [{ id, loai, noiDung, luaChon, dapAn, bai }] }])
// In ra link ca thi để thầy gửi cho học sinh.
// Bước sau: App Ngân hàng Hóa học sẽ có nút "Phát hành lên mạng" làm việc này
// trực tiếp từ tab Thi online — script này chỉ để thi thử đợt đầu.
//
// Ảnh minh họa bank v5 (THIET-KE.md D8): máy chủ cloud không có kho ảnh nên
// trước khi POST, mỗi ảnh mà đề thi dùng được nhúng thêm trường `data`
// (data URL base64) vào entry hinh. Thư mục ảnh lấy từ biến môi trường
// HINH_DIR, fallback thư mục `hinh/` cạnh file JSON ca thi. File ảnh thiếu
// -> in cảnh báo ra stderr, giữ entry không có data (học sinh vẫn thấy
// [HÌNH]). Chỉ nhúng ảnh ở vị trí học sinh được thấy (noiDung / luaChon:A-D);
// ảnh ở dapAn/loiGiai không gửi lên.
'use strict';
const fs = require('fs');
const path = require('path');

const HINH_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

// Nhúng ảnh vào payload (sửa tại chỗ). Trả về { embedded, missing, bytes }.
function embedHinh(payload, hinhDir) {
  let embedded = 0, missing = 0, bytes = 0;
  for (const exam of payload.exams || []) {
    for (const q of exam.cauHoi || []) {
      if (!Array.isArray(q.hinh)) continue;
      for (const e of q.hinh) {
        if (!e || typeof e.file !== 'string') continue;
        if (e.viTri !== 'noiDung' && !/^luaChon:[A-D]$/.test(String(e.viTri || ''))) continue;
        if (e.data) continue; // đã nhúng sẵn thì giữ nguyên
        const base = path.basename(e.file);
        if (base !== e.file || !HINH_MIME[path.extname(base).toLowerCase()]) {
          console.error(`Cảnh báo: bỏ qua ảnh không hợp lệ "${e.file}" (câu ${q.id}).`);
          missing++;
          continue;
        }
        let buf;
        try { buf = fs.readFileSync(path.join(hinhDir, base)); }
        catch (_) {
          console.error(`Cảnh báo: không tìm thấy file ảnh "${base}" (câu ${q.id}) trong ${hinhDir} — học sinh sẽ thấy [HÌNH] thay vì ảnh.`);
          missing++;
          continue;
        }
        e.data = `data:${HINH_MIME[path.extname(base).toLowerCase()]};base64,${buf.toString('base64')}`;
        embedded++;
        bytes += buf.length;
      }
    }
  }
  return { embedded, missing, bytes };
}

// Nhúng ảnh PNG công thức [CT] vào payload (Phase 3d, sửa tại chỗ).
// Như embedHinh nhưng chỉ chấp nhận file ct-*.png, chỉ nhúng ở vị trí học
// sinh được thấy (noiDung / luaChon:A-D). Ảnh PNG công thức nằm cùng thư
// mục hinhDir với ảnh minh họa (cùng gói bank-v5-images.zip). Trả về
// { embedded, missing, bytes }.
function embedCt(payload, hinhDir) {
  let embedded = 0, missing = 0, bytes = 0;
  for (const exam of payload.exams || []) {
    for (const q of exam.cauHoi || []) {
      if (!Array.isArray(q.ct)) continue;
      for (const e of q.ct) {
        if (!e || typeof e.file !== 'string') continue;
        if (e.viTri !== 'noiDung' && !/^luaChon:[A-D]$/.test(String(e.viTri || ''))) continue;
        if (e.data) continue; // đã nhúng sẵn thì giữ nguyên
        const base = path.basename(e.file);
        if (base !== e.file || !/^ct-.*\.png$/i.test(base)) {
          console.error(`Cảnh báo: bỏ qua công thức không hợp lệ "${e.file}" (câu ${q.id}).`);
          missing++;
          continue;
        }
        let buf;
        try { buf = fs.readFileSync(path.join(hinhDir, base)); }
        catch (_) {
          console.error(`Cảnh báo: không tìm thấy file công thức "${base}" (câu ${q.id}) trong ${hinhDir} — học sinh sẽ thấy [CTIMG] thay vì công thức.`);
          missing++;
          continue;
        }
        e.data = `data:image/png;base64,${buf.toString('base64')}`;
        embedded++;
        bytes += buf.length;
      }
    }
  }
  return { embedded, missing, bytes };
}

async function main() {
  const file = process.argv[2];
  const cloudUrl = (process.env.CLOUD_URL || 'http://localhost:3000').replace(/\/$/, '');
  const secret = process.env.TEACHER_SECRET || '';
  if (!file) {
    console.error('Cách dùng: CLOUD_URL=<link máy chủ> TEACHER_SECRET=<mã thầy> node tools/publish.js <file-ca-thi.json>');
    process.exit(1);
  }
  if (!secret) {
    console.error('Chưa đặt TEACHER_SECRET (mã thầy đã đặt trên máy chủ).');
    process.exit(1);
  }
  const payload = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
  if (!Array.isArray(payload.exams) || !payload.exams.length) {
    console.error('File ca thi phải có exams: [{ maDe, cauHoi: [...] }] với ít nhất 1 mã đề.');
    process.exit(1);
  }
  const hinhDir = process.env.HINH_DIR || path.join(path.dirname(path.resolve(file)), 'hinh');
  const emb = embedHinh(payload, hinhDir);
  if (emb.embedded) console.log(`Đã nhúng ${emb.embedded} ảnh (${Math.round(emb.bytes / 1024)} KB) vào ca thi.`);
  if (emb.missing) console.error(`Có ${emb.missing} ảnh thiếu/không hợp lệ — các câu đó vẫn phát hành được, học sinh sẽ thấy [HÌNH].`);
  // Phase 3d: nhúng thêm ảnh PNG công thức [CT] của riêng đề thi (cùng
  // thư mục hinhDir). Giới hạn body 25 MB: ảnh ct nhỏ (0,4–5,5 KB/file
  // ở bank v5) nên tổng vẫn đủ cho 1 ca thi thông thường.
  const embCt = embedCt(payload, hinhDir);
  if (embCt.embedded) console.log(`Đã nhúng ${embCt.embedded} công thức (${Math.round(embCt.bytes / 1024)} KB) vào ca thi.`);
  if (embCt.missing) console.error(`Có ${embCt.missing} công thức thiếu/không hợp lệ — các câu đó vẫn phát hành được, học sinh sẽ thấy [CTIMG].`);
  const res = await fetch(`${cloudUrl}/api/admin/publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Teacher-Secret': secret },
    body: JSON.stringify(payload),
  });
  const j = await res.json();
  if (!j.ok) {
    console.error('Phát hành thất bại:', j.error || res.status);
    process.exit(1);
  }
  console.log('Đã phát hành ca thi: ' + (payload.tenCa || ''));
  console.log('Mã ca: ' + j.maCa);
  console.log('Link ca thi (gửi cho học sinh): ' + j.url);
  console.log('Mã đề: ' + (j.maDe || []).join(', '));
}

if (require.main === module) main().catch((e) => { console.error('Lỗi:', e.message); process.exit(1); });

module.exports = { embedHinh, embedCt };
