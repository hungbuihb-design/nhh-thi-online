// Kiểm thử công thức [CT] bank v5 ở thi online cloud — Phase 3d, app 0.4.3.
// Chạy: node test-server-ct.js (trong thư mục server/)
// Kiểm tra (Node thuần, máy chủ thật chạy local với bộ nhớ, không cần mạng):
//  - tools/publish.js embedCt: nhúng base64 đúng file ct-*.png, thiếu file
//    -> giữ entry không data, ct dapAn/loiGiai và tên traversal/không phải
//    ct-*.png không được nhúng, entry đã có data thì giữ nguyên.
//  - views.publicExam: chỉ gửi ct ở noiDung/luaChon kèm data (+ inline/
//    moTa), không lộ dapAn/loiGiai; script trang làm bài hợp lệ cú pháp
//    và có renderCt/ctImgs; renderCt thay marker đúng (display/inline,
//    thiếu data, [CT] trần, moTa caption, không escape kép sau renderHinh).
//  - POST /api/admin/publish với đề có ct -> 200; store giữ nguyên ct/data;
//    học sinh vào ca nhận được đề kèm công thức, không thấy đáp án; chấm
//    điểm vẫn đúng khi câu có ct.
//  - Giới hạn body 25 MB vẫn đủ: ca thi 40 câu x 3 công thức với ảnh PNG
//    lớn nhất thật trong bank v5 vẫn nhỏ hơn 25 MB nhiều.
// Thoát mã khác 0 nếu có test fail.
'use strict';

process.env.TEACHER_SECRET = 'mat-thay-test-ct';
delete process.env.DATABASE_URL;

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const JSZip = require('jszip');

const views = require('./views');
const { embedCt } = require('./tools/publish');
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
const GOP = path.join(__dirname, '..', '..', 'khoi-phuc-hinh', 'gop-v5');

function examWithCt(dataB64) {
  return {
    maDe: '1001', tenDe: 'Thi thử có công thức', thoiGianPhut: 15,
    cauHoi: [{
      id: 'Q1', loai: 'multiple_choice', mucDo: 'N',
      noiDung: 'Phương trình (4) [CTIMG:1] (5) cho biết gì?',
      luaChon: { A: 'a', B: 'b', C: 'c', D: 'd' },
      dapAn: 'B', loiGiai: 'Đáp án B.',
      ct: [{ file: 'ct-TEST-ct01.png', viTri: 'noiDung', thuTu: 1, nhom: 1, moTa: '', inline: false, data: dataB64 }],
    }],
  };
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'server-ct-test-'));
  const hinhDir = path.join(tmp, 'hinh');
  fs.mkdirSync(hinhDir, { recursive: true });
  fs.writeFileSync(path.join(hinhDir, 'ct-TEST-ct01.png'), PNG_1X1);

  // 1. embedCt (publish.js).
  check('embedCt: nhúng base64 đúng file ct-*.png', () => {
    const payload = { exams: [examWithCt(null)] };
    const r = embedCt(payload, hinhDir);
    assert.strictEqual(r.embedded, 1);
    assert.strictEqual(r.missing, 0);
    assert.strictEqual(r.bytes, PNG_1X1.length);
    assert.ok(payload.exams[0].cauHoi[0].ct[0].data.startsWith('data:image/png;base64,'), 'thiếu data URL');
  });
  check('embedCt: file thiếu -> missing=1, giữ entry không data', () => {
    const payload = { exams: [examWithCt(null)] };
    payload.exams[0].cauHoi[0].ct[0].file = 'ct-khong-co-ct99.png';
    const r = embedCt(payload, hinhDir);
    assert.strictEqual(r.embedded, 0);
    assert.strictEqual(r.missing, 1);
    assert.strictEqual(payload.exams[0].cauHoi[0].ct[0].data, null);
  });
  check('embedCt: ct dapAn/loiGiai, tên không phải ct-*.png, traversal đều không nhúng', () => {
    const payload = { exams: [examWithCt(null)] };
    const q = payload.exams[0].cauHoi[0];
    q.ct.push(
      { file: 'ct-TEST-ct02.png', viTri: 'dapAn', thuTu: 1, nhom: 1, moTa: '', inline: false },
      { file: 'ct-TEST-ct03.png', viTri: 'loiGiai', thuTu: 1, nhom: 1, moTa: '', inline: false },
      { file: 'hinh-123.png', viTri: 'noiDung', thuTu: 1, nhom: 2, moTa: '', inline: false },
      { file: '../secret.png', viTri: 'noiDung', thuTu: 1, nhom: 3, moTa: '', inline: false },
    );
    const r = embedCt(payload, hinhDir);
    assert.strictEqual(r.embedded, 1, 'chỉ nhúng đúng 1 entry noiDung hợp lệ');
    // missing=2: chỉ 2 entry noiDung tên không hợp lệ bị tính missing; ct
    // dapAn/loiGiai bị bỏ qua lặng lẽ (không tính missing), như embedHinh.
    assert.strictEqual(r.missing, 2, '2 entry noiDung tên không hợp lệ tính là missing');
    assert.strictEqual(q.ct[1].data, undefined, 'không được nhúng ct dapAn');
    assert.strictEqual(q.ct[2].data, undefined, 'không được nhúng ct loiGiai');
  });
  check('embedCt: entry đã có data thì giữ nguyên, không đọc lại file', () => {
    const payload = { exams: [examWithCt('data:image/png;base64,CO-SAN')] };
    const r = embedCt(payload, hinhDir);
    assert.strictEqual(r.embedded, 0);
    assert.strictEqual(payload.exams[0].cauHoi[0].ct[0].data, 'data:image/png;base64,CO-SAN');
  });

  // 2. views.publicExam + examEntryPage.
  check('publicExam: gửi ct noiDung/luaChon kèm data (+ inline/moTa), loại ct dapAn/loiGiai, không lộ đáp án', () => {
    const exam = examWithCt('data:image/png;base64,AAA');
    const q = exam.cauHoi[0];
    q.ct.push(
      { file: 'ct-TEST-ct02.png', viTri: 'dapAn', thuTu: 1, nhom: 1, moTa: '', inline: false, data: 'data:image/png;base64,BBB' },
      { file: 'ct-TEST-ct03.png', viTri: 'luaChon:B', thuTu: 1, nhom: 1, moTa: 'Sơ đồ', inline: true, data: 'data:image/png;base64,CCC' },
    );
    const pub = views.publicExam(exam);
    assert.strictEqual(pub.cauHoi[0].ct.length, 2, 'chỉ giữ ct noiDung + luaChon:B');
    assert.strictEqual(pub.cauHoi[0].ct[0].data, 'data:image/png;base64,AAA');
    assert.strictEqual(pub.cauHoi[0].ct[1].inline, true);
    assert.strictEqual(pub.cauHoi[0].ct[1].moTa, 'Sơ đồ');
    const s = JSON.stringify(pub);
    assert.ok(!s.includes('dapAn') && !s.includes('loiGiai'), 'không được lộ dapAn/loiGiai');
    assert.ok(!s.includes('BBB'), 'không được gửi ct đáp án');
  });
  check('examEntryPage: script trình duyệt hợp lệ cú pháp, có renderCt/ctImgs', () => {
    const html = views.examEntryPage({ id: 'CA-X', tenCa: 'Test', moLuc: null, dongLuc: null, hienDapAn: 'ngay', coMatKhau: false }, '');
    assert.ok(html.includes('function renderCt'), 'thiếu renderCt');
    assert.ok(html.includes('function ctImgs'), 'thiếu ctImgs');
    assert.ok(html.includes('(chưa có công thức)</small>'), 'thiếu ghi chú chưa có công thức');
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    assert.ok(scripts.length >= 1, 'không tìm thấy khối script');
    for (const src of scripts) new vm.Script(src); // ném lỗi nếu sai cú pháp
  });

  // Trích function declaration khỏi script trang làm bài (đếm ngoặc nhọn).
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
  function ctCtx() {
    const html = views.examEntryPage({ id: 'CA-X', tenCa: 'Test', moLuc: null, dongLuc: null, hienDapAn: 'ngay', coMatKhau: false }, '');
    const src = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('function renderCt'));
    assert.ok(src, 'không tìm thấy script chứa renderCt');
    const ctx = {};
    vm.createContext(ctx);
    for (const fn of ['escH', 'ctImgs', 'renderCt']) vm.runInContext(extractFn(src, fn), ctx);
    return ctx;
  }
  check('renderCt (client): display -> <img> khối, không còn marker', () => {
    const ctx = ctCtx();
    ctx.q = { ct: [{ file: 'a.png', viTri: 'noiDung', thuTu: 1, nhom: 1, moTa: '', inline: false, data: 'data:image/png;base64,AAA' }] };
    const out = vm.runInContext(`renderCt('Phương trình (4) [CTIMG:1] (5)', q, 'noiDung')`, ctx);
    assert.ok(out.includes('<img src="data:image/png;base64,AAA"'), out);
    assert.ok(out.includes('display:block'), out);
    assert.ok(!out.includes('[CTIMG'), out);
  });
  check('renderCt (client): inline -> height:1.4em, không dùng display:block', () => {
    const ctx = ctCtx();
    ctx.q = { ct: [{ file: 'a.png', viTri: 'noiDung', thuTu: 1, nhom: 1, moTa: '', inline: true, data: 'data:image/png;base64,AAA' }] };
    const out = vm.runInContext(`renderCt('Nhiệt lượng là [CTIMG:1] jun.', q, 'noiDung')`, ctx);
    assert.ok(out.includes('height:1.4em'), out);
    assert.ok(!out.includes('display:block'), out);
  });
  check('renderCt (client): sai viTri không chèn; thiếu data -> giữ marker + ghi chú', () => {
    const ctx = ctCtx();
    ctx.q = { ct: [{ file: 'a.png', viTri: 'noiDung', thuTu: 1, nhom: 1, moTa: '', inline: false, data: 'data:image/png;base64,AAA' }] };
    const out1 = vm.runInContext(`renderCt('[CTIMG:1]', q, 'loiGiai')`, ctx);
    assert.ok(out1.includes('[CTIMG:1]'), out1);
    assert.ok(out1.includes('(chưa có công thức)'), out1);
    ctx.q = { ct: [{ file: 'a.png', viTri: 'noiDung', thuTu: 1, nhom: 1, moTa: '', inline: false, data: null }] };
    const out2 = vm.runInContext(`renderCt('[CTIMG:1]', q, 'noiDung')`, ctx);
    assert.ok(out2.includes('[CTIMG:1] <small>(chưa có công thức)</small>'), out2);
  });
  check('renderCt (client): [CT] trần -> giữ marker + ghi chú, không đụng [CTIMG:n]', () => {
    const ctx = ctCtx();
    ctx.q = { ct: [{ file: 'a.png', viTri: 'noiDung', thuTu: 1, nhom: 1, moTa: '', inline: false, data: 'data:image/png;base64,AAA' }] };
    const out = vm.runInContext(`renderCt('Phương trình: [CTIMG:1][CT] tiếp theo.', q, 'noiDung')`, ctx);
    assert.ok(out.includes('[CT] <small>(chưa có công thức)</small>'), out);
    assert.ok(!out.includes('[CTIMG:1]'), out);
  });
  check('renderCt (client): moTa làm caption + alt (bỏ thẻ sub)', () => {
    const ctx = ctCtx();
    ctx.q = { ct: [{ file: 'a.png', viTri: 'noiDung', thuTu: 1, nhom: 1, moTa: 'Sơ đồ H<sub>2</sub>SO<sub>4</sub>', inline: false, data: 'data:image/png;base64,AAA' }] };
    const out = vm.runInContext(`renderCt('Xem [CTIMG:1]', q, 'noiDung')`, ctx);
    // Caption escape HTML (moTa là dữ liệu từ payload, không tin cậy tuyệt
    // đối) nên <sub> hiển thị dạng text; alt thì bỏ thẻ -> thuần.
    assert.ok(out.includes('Sơ đồ H&lt;sub&gt;2&lt;/sub&gt;SO&lt;sub&gt;4&lt;/sub&gt;</div>'), out);
    assert.ok(out.includes('alt="Sơ đồ H2SO4"'), out);
  });
  check('renderCt (client): text không marker -> nguyên vẹn; không escape kép sau renderHinh', () => {
    const ctx = ctCtx();
    ctx.q = { ct: [] };
    const out = vm.runInContext(`renderCt('Câu không có công thức.', q, 'noiDung')`, ctx);
    assert.strictEqual(out, 'Câu không có công thức.');
    // Text đã qua renderHinh (chứa <img>) không bị escape lại thành &lt;img.
    ctx.q = { ct: [{ file: 'a.png', viTri: 'noiDung', thuTu: 1, nhom: 1, moTa: '', inline: false, data: 'data:image/png;base64,AAA' }] };
    const out2 = vm.runInContext(`renderCt('<img src="data:image/png;base64,HHH" alt="Hình"> [CTIMG:1]', q, 'noiDung')`, ctx);
    assert.ok(out2.includes('<img src="data:image/png;base64,HHH"'), out2);
    assert.ok(!out2.includes('&lt;img'), out2);
    assert.ok(out2.includes('data:image/png;base64,AAA'), out2);
  });
  check('gradeSubmission: câu có ct vẫn chấm đúng', () => {
    const exam = examWithCt('data:image/png;base64,AAA');
    const kq = gradeSubmission(exam, { Q1: 'B' });
    assert.strictEqual(kq.diemTuDong, 10);
  });

  // 3. Giới hạn body 25 MB vẫn đủ: ca thi 40 câu x 3 công thức với ảnh PNG
  // lớn nhất thật trong bank v5.
  await checkAsync('giới hạn 25 MB: ca thi 40 câu x 3 ct (ảnh lớn nhất thật) vẫn < 25 MB', async () => {
    const imgZip = await JSZip.loadAsync(fs.readFileSync(path.join(GOP, 'bank-v5-images.zip')));
    let maxSize = 0, maxName = '';
    for (const [name, entry] of Object.entries(imgZip.files)) {
      if (!/^ct-.*\.png$/.test(name)) continue;
      const buf = await entry.async('nodebuffer');
      if (buf.length > maxSize) { maxSize = buf.length; maxName = name; }
    }
    assert.ok(maxSize > 0, 'không tìm thấy PNG ct nào trong zip');
    const bigData = 'data:image/png;base64,' + Buffer.alloc(maxSize, 0x41).toString('base64');
    const qs = [];
    for (let i = 0; i < 40; i++) {
      qs.push({
        id: 'Q' + i, loai: 'multiple_choice', mucDo: 'N',
        noiDung: `Câu ${i} [CTIMG:1] [CTIMG:2] [CTIMG:3]`, luaChon: { A: 'a', B: 'b', C: 'c', D: 'd' },
        dapAn: 'A', loiGiai: '',
        ct: [1, 2, 3].map((n) => ({ file: `ct-Q${i}-ct0${n}.png`, viTri: 'noiDung', thuTu: n, nhom: n, moTa: '', inline: false, data: bigData })),
      });
    }
    const payload = { tenCa: 'Ca thi ct lớn nhất', exams: [{ maDe: '1001', tenDe: 'Test', thoiGianPhut: 45, cauHoi: qs }] };
    const size = JSON.stringify(payload).length;
    console.log(`    (ảnh ct lớn nhất thật: ${maxName} ${maxSize} B; payload 40 câu x 3 ct: ${(size / 1024 / 1024).toFixed(2)} MB)`);
    assert.ok(size < 25 * 1024 * 1024, `payload ${(size / 1024 / 1024).toFixed(2)} MB vượt giới hạn 25 MB`);
  });

  // 4. Máy chủ thật (bộ nhớ): publish đề có ct -> 200; store giữ ct/data;
  // học sinh vào ca nhận đề kèm công thức, không thấy đáp án.
  const server = await serverMod.startServer(0);
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const headers = { 'Content-Type': 'application/json', 'X-Teacher-Secret': 'mat-thay-test-ct' };
  try {
    let maCa = null;
    await checkAsync('publish đề có ct -> 200', async () => {
      const payload = { tenCa: 'Ca thi có công thức', exams: [examWithCt('data:image/png;base64,AAA')] };
      const r = await fetch(`${base}/api/admin/publish`, { method: 'POST', headers, body: JSON.stringify(payload) });
      const j = await r.json();
      assert.strictEqual(r.status, 200, 'status=' + r.status + ' ' + JSON.stringify(j).slice(0, 200));
      assert.strictEqual(j.ok, true);
      maCa = j.maCa;
    });
    await checkAsync('store giữ nguyên ct/data sau khi publish', async () => {
      const session = await serverMod.store.getSession(maCa);
      assert.ok(session, 'không tìm thấy ca thi trong store');
      const c = session.exams[0].cauHoi[0].ct;
      assert.strictEqual(c.length, 1);
      assert.ok(c[0].data.startsWith('data:image/png;base64,'), 'data URL công thức bị mất trong store');
      assert.strictEqual(session.exams[0].cauHoi[0].dapAn, 'B', 'dapAn phải còn trong store (chỉ lược khi gửi cho học sinh)');
    });
    await checkAsync('học sinh vào ca nhận đề kèm công thức (publicExam), không thấy đáp án', async () => {
      const r = await fetch(`${base}/api/ca/${maCa}/vao`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hoTen: 'Nguyễn Văn A', sbd: '01', password: '' }),
      });
      const j = await r.json();
      assert.strictEqual(r.status, 200, JSON.stringify(j).slice(0, 200));
      assert.strictEqual(j.ok, true);
      assert.strictEqual(j.exam.cauHoi[0].ct.length, 1);
      assert.ok(j.exam.cauHoi[0].ct[0].data.startsWith('data:image/png;base64,'));
      assert.ok(!('dapAn' in j.exam.cauHoi[0]), 'không được lộ dapAn cho học sinh');
    });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    try { await serverMod.store.close(); } catch (_) {}
  }

  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {}
  console.log(`\ntest-server-ct: ${passed} ĐẠT, ${failed} FAIL`);
  if (failed > 0) process.exit(1);
  console.log('test-server-ct: TẤT CẢ ĐẠT');
}

main().catch((err) => { console.error('LỖI CHẠY TEST:', err); process.exit(1); });
