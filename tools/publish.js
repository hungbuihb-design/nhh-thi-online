// Phát hành ca thi lên máy chủ cloud — server/tools/publish.js.
// Cách dùng:
//   CLOUD_URL=https://nhh-thi-online.onrender.com TEACHER_SECRET=<mã thầy> \
//     node tools/publish.js tools/sample-exam.json
// File JSON: { tenCa, password, moLuc, dongLuc, hienDapAn, attemptPolicy, exams }
// (exams: [{ maDe, tenDe, thoiGianPhut, cauHoi: [{ id, loai, noiDung, luaChon, dapAn, bai }] }])
// In ra link ca thi để thầy gửi cho học sinh.
// Bước sau: App Ngân hàng Hóa học sẽ có nút "Phát hành lên mạng" làm việc này
// trực tiếp từ tab Thi online — script này chỉ để thi thử đợt đầu.
'use strict';
const fs = require('fs');
const path = require('path');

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

main().catch((e) => { console.error('Lỗi:', e.message); process.exit(1); });
