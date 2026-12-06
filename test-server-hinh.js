// Kiểm thử ảnh bank v5 ở thi online cloud — Giai đoạn 2b, app 0.4.3 (THIET-KE.md D8).
// Chạy: node test-server-hinh.js (trong thư mục server/)
// Kiểm tra (Node thuần, máy chủ thật chạy local với bộ nhớ, không cần mạng):
//  - tools/publish.js embedHinh: nhúng base64 đúng file, thiếu file -> cảnh
//    báo stderr + giữ entry không data, ảnh dapAn/loiGiai và tên traversal
//    không được nhúng.
//  - views.publicExam: chỉ gửi hinh ở noiDung/luaChon kèm data, không lộ
//    dapAn/loiGiai; script trang làm bài hợp lệ cú pháp và có renderHinh.
//  - POST /api/admin/publish với body ~3 MB (ảnh base64) -> 200 (giới hạn
//    đã nới lên 25 MB, trước đây 2 MB sẽ lỗi); body > 25 MB -> bị từ chối.
//  - Ca thi đã publish giữ nguyên hinh/data trong store; học sinh vào ca
//    nhận được đề kèm ảnh; chấm điểm vẫn đúng khi câu có hinh.
// Thoát mã khác 0 nếu có test fail.
'use strict';

process.env.TEACHER_SECRET = 'mat-thay-test-hinh';
delete process.env.DATABASE_URL;

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const views = require('./views');
const { embedHinh } = require('./tools/publish');
const { gradeSubmission } = require('./grade');
const serverMod = require('./index');

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`✓ ${name}`); }
  catch (e) { failed++; console.error(`✗ FAIL: ${name}\n    ${e.message}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); passed++; console.log(`✓ ${name}`); }
  catch (e) { failed++; console.error(`✗ FAIL: ${name}\n    ${e.message}`); }
}

const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function examWithHinh(dataB64) {
  return {
    maDe: '1001', tenDe: 'Thi thử có hình', thoiGianPhut: 15,
    cauHoi: [{
      id: 'Q1', loai: 'multiple_choice', mucDo: 'N',
      noiDung: 'Xem hình [HÌNH] rồi trả lời.',
      luaChon: { A: 'a', B: 'b', C: 'c', D: 'd' },
      dapAn: 'B', loiGiai: 'Đáp án B.',
      hinh: [{ file: 'test-hinh.png', viTri: 'noiDung', thuTu: 1, nhom: 1, moTa: '', data: dataB64 }],
    }],
  };
}

async function main() {
  // 1. embedHinh (publish.js).
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'server-hinh-test-'));
  const hinhDir = path.join(tmp, 'hinh');
  fs.mkdirSync(hinhDir, { recursive: true });
  fs.writeFileSync(path.join(hinhDir, 'test-hinh.png'), PNG_1X1);

  check('embedHinh: nhúng data URL đúng file ảnh', () => {
    const payload = { exams: [{ maDe: '1001', cauHoi: [{ id: 'Q1', loai: 'multiple_choice', noiDung: 'x [HÌNH]', hinh: [{ file: 'test-hinh.png', viTri: 'noiDung', thuTu: 1, nhom: 1 }] }] }] };
    const r = embedHinh(payload, hinhDir);
    assert.strictEqual(r.embedded, 1);
    assert.strictEqual(r.missing, 0);
    assert.ok(payload.exams[0].cauHoi[0].hinh[0].data.startsWith('data:image/png;base64,'));
    assert.strictEqual(Buffer.from(payload.exams[0].cauHoi[0].hinh[0].data.split(',')[1], 'base64').toString('hex'), PNG_1X1.toString('hex'));
  });
  check('embedHinh: file thiếu -> cảnh báo stderr, giữ entry không data', () => {
    const errs = [];
    const orig = console.error;
    console.error = (...a) => errs.push(a.join(' '));
    try {
      const payload = { exams: [{ maDe: '1001', cauHoi: [{ id: 'Q1', loai: 'multiple_choice', noiDung: 'x [HÌNH]', hinh: [{ file: 'khong-co.png', viTri: 'noiDung', thuTu: 1, nhom: 1 }] }] }] };
      const r = embedHinh(payload, hinhDir);
      assert.strictEqual(r.embedded, 0);
      assert.strictEqual(r.missing, 1);
      assert.strictEqual(payload.exams[0].cauHoi[0].hinh[0].data, undefined);
      assert.ok(errs.some((e) => e.includes('khong-co.png')), 'phải cảnh báo tên file thiếu');
    } finally { console.error = orig; }
  });
  check('embedHinh: ảnh dapAn/loiGiai và tên traversal không được nhúng', () => {
    const payload = { exams: [{ maDe: '1001', cauHoi: [{ id: 'Q1', loai: 'multiple_choice', noiDung: 'x', hinh: [
      { file: 'test-hinh.png', viTri: 'dapAn', thuTu: 1, nhom: 1 },
      { file: 'test-hinh.png', viTri: 'loiGiai', thuTu: 1, nhom: 1 },
      { file: '../secret.png', viTri: 'noiDung', thuTu: 1, nhom: 1 },
    ] }] }] };
    const r = embedHinh(payload, hinhDir);
    assert.strictEqual(r.embedded, 0);
    assert.ok(payload.exams[0].cauHoi[0].hinh.every((e) => !e.data));
  });

  // 2. views.publicExam + examEntryPage.
  check('publicExam: gửi hinh noiDung kèm data, loại hinh dapAn/loiGiai, không lộ đáp án', () => {
    const exam = examWithHinh('data:image/png;base64,AAA');
    exam.cauHoi[0].hinh.push({ file: 'da.png', viTri: 'dapAn', thuTu: 1, nhom: 1, data: 'data:image/png;base64,BBB' });
    const pub = views.publicExam(exam);
    assert.strictEqual(pub.cauHoi[0].hinh.length, 1);
    assert.strictEqual(pub.cauHoi[0].hinh[0].data, 'data:image/png;base64,AAA');
    const s = JSON.stringify(pub);
    assert.ok(!s.includes('dapAn') && !s.includes('loiGiai'), 'không được lộ dapAn/loiGiai');
    assert.ok(!s.includes('BBB'), 'không được gửi ảnh đáp án');
  });
  check('examEntryPage: script trình duyệt hợp lệ cú pháp, có renderHinh/hinhImgs', () => {
    const html = views.examEntryPage({ id: 'CA-X', tenCa: 'Test', moLuc: null, dongLuc: null, hienDapAn: 'ngay', coMatKhau: false }, '');
    assert.ok(html.includes('function renderHinh'), 'thiếu renderHinh');
    assert.ok(html.includes('function hinhImgs'), 'thiếu hinhImgs');
    assert.ok(html.includes('(chưa có hình)</small>'), 'thiếu ghi chú chưa có hình');
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    assert.ok(scripts.length >= 1, 'không tìm thấy khối script');
    for (const src of scripts) new vm.Script(src); // ném lỗi nếu sai cú pháp
  });

  // Trích 1 function declaration khỏi script trang làm bài (đếm ngoặc nhọn).
  function extractFn(src, name) {
    const i = src.indexOf('function ' + name + '(');
    assert.ok(i >= 0, 'không tìm thấy function ' + name);
    let j = src.indexOf('{', i);
    let depth = 0;
    for (; j < src.length; j++) {
      if (src[j] === '{') depth++;
      else if (src[j] === '}') { depth--; if (depth === 0) return src.slice(i, j + 1); }
    }
    throw new Error('không đóng được function ' + name);
  }
  check('renderHinh (client): marker mô tả -> ảnh + caption + alt', () => {
    const html = views.examEntryPage({ id: 'CA-X', tenCa: 'Test', moLuc: null, dongLuc: null, hienDapAn: 'ngay', coMatKhau: false }, '');
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    const src = scripts.find((s) => s.includes('function renderHinh'));
    assert.ok(src, 'không tìm thấy script chứa renderHinh');
    const ctx = {};
    vm.createContext(ctx);
    for (const fn of ['escH', 'hinhImgs', 'renderHinh']) vm.runInContext(extractFn(src, fn), ctx);
    ctx.q = { hinh: [{ file: 'a.png', viTri: 'noiDung', thuTu: 1, nhom: 1, data: 'data:image/png;base64,AAA' }] };
    const out = vm.runInContext(`renderHinh('Công thức [HÌNH: công thức cấu tạo của nicotine] cho như hình.', q, { k: 0 })`, ctx);
    assert.ok(out.includes('<img src="data:image/png;base64,AAA"'), out);
    assert.ok(out.includes('alt="công thức cấu tạo của nicotine"'), out);
    assert.ok(out.includes('công thức cấu tạo của nicotine</div>'), out);
    assert.ok(!out.includes('[HÌNH'), out);
    assert.ok(out.includes('background:#fff'), 'ảnh phải có nền trắng (PNG đen-trên-nền-trong-suốt)');
  });
  check('renderHinh (client): marker mô tả không ảnh -> giữ marker gốc + ghi chú', () => {
    const html = views.examEntryPage({ id: 'CA-X', tenCa: 'Test', moLuc: null, dongLuc: null, hienDapAn: 'ngay', coMatKhau: false }, '');
    const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('function renderHinh'));
    const ctx = {};
    vm.createContext(ctx);
    for (const fn of ['escH', 'hinhImgs', 'renderHinh']) vm.runInContext(extractFn(src, fn), ctx);
    ctx.q = {};
    const out = vm.runInContext(`renderHinh('Xem [HÌNH: đồ thị pH] để trả lời.', q, { k: 0 })`, ctx);
    assert.strictEqual(out, 'Xem [HÌNH: đồ thị pH] <small>(chưa có hình)</small> để trả lời.');
  });
  check('renderHinh (client): trộn trần + mô tả, đếm chung nhom 1→2', () => {
    const html = views.examEntryPage({ id: 'CA-X', tenCa: 'Test', moLuc: null, dongLuc: null, hienDapAn: 'ngay', coMatKhau: false }, '');
    const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('function renderHinh'));
    const ctx = {};
    vm.createContext(ctx);
    for (const fn of ['escH', 'hinhImgs', 'renderHinh']) vm.runInContext(extractFn(src, fn), ctx);
    ctx.q = { hinh: [
      { file: 'a.png', viTri: 'noiDung', thuTu: 1, nhom: 1, data: 'data:image/png;base64,AAA' },
      { file: 'b.png', viTri: 'noiDung', thuTu: 1, nhom: 2, data: 'data:image/png;base64,BBB' },
    ] };
    const out = vm.runInContext(`renderHinh('Hình 1 [HÌNH] và hình 2 [HÌNH: phổ khối lượng].', q, { k: 0 })`, ctx);
    assert.ok(out.includes('data:image/png;base64,AAA'), out);
    assert.ok(out.includes('data:image/png;base64,BBB'), out);
    assert.ok(out.includes('phổ khối lượng</div>'), out);
    assert.ok(!out.includes('[HÌNH'), out);
  });
  check('gradeSubmission: câu có hinh vẫn chấm đúng', () => {
    const exam = examWithHinh('data:image/png;base64,AAA');
    const kq = gradeSubmission(exam, { Q1: 'B' });
    assert.strictEqual(kq.diemTuDong, 10);
  });

  // 4. Máy chủ thật (bộ nhớ): publish body ~3 MB -> 200; > 25 MB -> từ chối.
  const server = await serverMod.startServer(0);
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const headers = { 'Content-Type': 'application/json', 'X-Teacher-Secret': 'mat-thay-test-hinh' };
  try {
    let maCa = null;
    await checkAsync('publish body ~3 MB (ảnh base64) -> 200 (giới hạn 25 MB)', async () => {
      const bigData = 'data:image/png;base64,' + Buffer.alloc(3 * 1024 * 1024, 0x41).toString('base64');
      const payload = { tenCa: 'Ca thi ảnh lớn', exams: [examWithHinh(bigData)] };
      assert.ok(JSON.stringify(payload).length > 2 * 1024 * 1024, 'payload test phải vượt 2 MB');
      const r = await fetch(`${base}/api/admin/publish`, { method: 'POST', headers, body: JSON.stringify(payload) });
      const j = await r.json();
      assert.strictEqual(r.status, 200, 'status=' + r.status + ' ' + JSON.stringify(j).slice(0, 200));
      assert.strictEqual(j.ok, true);
      maCa = j.maCa;
    });
    await checkAsync('store giữ nguyên hinh/data sau khi publish', async () => {
      const session = await serverMod.store.getSession(maCa);
      assert.ok(session, 'không tìm thấy ca thi trong store');
      const h = session.exams[0].cauHoi[0].hinh;
      assert.strictEqual(h.length, 1);
      assert.ok(h[0].data.startsWith('data:image/png;base64,'), 'data URL bị mất trong store');
      assert.strictEqual(session.exams[0].cauHoi[0].dapAn, 'B', 'dapAn phải còn trong store (chỉ lược khi gửi cho học sinh)');
    });
    await checkAsync('học sinh vào ca nhận đề kèm ảnh (publicExam), không thấy đáp án', async () => {
      const r = await fetch(`${base}/api/ca/${maCa}/vao`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hoTen: 'Nguyễn Văn A', sbd: '01', password: '' }),
      });
      const j = await r.json();
      assert.strictEqual(r.status, 200, JSON.stringify(j).slice(0, 200));
      assert.strictEqual(j.ok, true);
      assert.strictEqual(j.exam.cauHoi[0].hinh.length, 1);
      assert.ok(j.exam.cauHoi[0].hinh[0].data.startsWith('data:image/png;base64,'));
      assert.ok(!('dapAn' in j.exam.cauHoi[0]), 'không được lộ dapAn cho học sinh');
    });
    await checkAsync('publish body > 25 MB -> bị từ chối (400 hoặc ngắt kết nối)', async () => {
      const hugeData = 'data:image/png;base64,' + Buffer.alloc(26 * 1024 * 1024, 0x41).toString('base64');
      const payload = { tenCa: 'Ca thi quá lớn', exams: [examWithHinh(hugeData)] };
      let rejected = false;
      try {
        const r = await fetch(`${base}/api/admin/publish`, { method: 'POST', headers, body: JSON.stringify(payload) });
        if (r.status === 400) {
          const j = await r.json();
          rejected = /quá lớn|25 MB/.test(j.error || '');
        }
      } catch (_) {
        rejected = true; // máy chủ ngắt kết nối khi body vượt giới hạn
      }
      assert.ok(rejected, 'body > 25 MB phải bị từ chối');
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    try { await serverMod.store.close(); } catch (_) {}
  }

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  console.log(`\ntest-server-hinh: ${passed} ĐẠT, ${failed} FAIL`);
  if (failed > 0) process.exit(1);
  console.log('test-server-hinh: TẤT CẢ ĐẠT');
}

main().catch((e) => { console.error('✗ test-server-hinh CRASH:', e); process.exit(1); });
