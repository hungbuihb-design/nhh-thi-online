// Kiểm thử trang Cấp mã bản quyền trên máy chủ — server/tools/test-license.js.
// Chạy: node tools/test-license.js   (hoặc npm test trong server/ — chạy kèm test-server.js)
// Dùng khóa THỬ (không phải khóa thật): logic sinh mã phải khớp gen-license.js
// (cùng HMAC-SHA256, cùng định dạng NHH-…), kiểm tra cả trường hợp chưa đặt
// LICENSE_SECRET (trang phải báo rõ bằng tiếng Việt, không crash).
// KHÔNG cần mạng, KHÔNG cần Postgres (bộ nhớ).
'use strict';

process.env.TEACHER_SECRET = 'test-secret-123';
process.env.LICENSE_SECRET = 'test-license-secret-xyz';
delete process.env.DATABASE_URL;

const assert = require('assert');
const crypto = require('crypto');
const { startServer, makeLicenseKey, validateMachineCode } = require('../index');

let pass = 0;
let fail = 0;
const failures = [];
function check(name, fn) {
  try { fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; failures.push(`${name}: ${e.message}`); console.error(`  FAIL ${name}: ${e.message}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); pass++; console.log(`  PASS ${name}`); }
  catch (e) { fail++; failures.push(`${name}: ${e.message}`); console.error(`  FAIL ${name}: ${e.message}`); }
}

// Mã kỳ vọng tính độc lập bằng crypto (không qua code máy chủ).
function expectedKey(machineCode, secret) {
  const h = crypto.createHmac('sha256', secret).update(machineCode, 'utf8').digest('hex').toUpperCase().slice(0, 20);
  return `NHH-${h.slice(0, 4)}-${h.slice(4, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}`;
}

const TEST_SECRET = 'test-license-secret-xyz';
const TEACHER = 'test-secret-123';
const MC = 'TEST-0000-0000-0000';

async function main() {
  console.log('== Test cấp mã bản quyền (server) ==');

  // ---- Nhóm 1: hàm thuần (không cần HTTP) ----
  check('makeLicenseKey khớp HMAC độc lập', () => {
    assert.strictEqual(makeLicenseKey(MC, TEST_SECRET), expectedKey(MC, TEST_SECRET));
    assert.strictEqual(makeLicenseKey('DEMO-1111-2222-3333', TEST_SECRET), expectedKey('DEMO-1111-2222-3333', TEST_SECRET));
  });
  check('makeLicenseKey đúng định dạng NHH-…', () => {
    assert.match(makeLicenseKey(MC, TEST_SECRET), /^NHH-([0-9A-F]{4}-){4}[0-9A-F]{4}$/);
  });
  check('makeLicenseKey khác mã máy cho mã khác', () => {
    assert.notStrictEqual(makeLicenseKey(MC, TEST_SECRET), makeLicenseKey('TEST-0000-0000-0001', TEST_SECRET));
  });
  check('makeLicenseKey khác khóa cho mã khác', () => {
    assert.notStrictEqual(makeLicenseKey(MC, TEST_SECRET), makeLicenseKey(MC, 'khoa-khac-123'));
  });
  check('validateMachineCode: chuẩn hóa + chấp nhận không gạch nối', () => {
    assert.strictEqual(validateMachineCode('test-0000-0000-0000'), 'TEST-0000-0000-0000');
    assert.strictEqual(validateMachineCode('TEST000000000000'), 'TEST-0000-0000-0000');
    assert.strictEqual(validateMachineCode('  test-0000-0000-0000  '), 'TEST-0000-0000-0000');
  });
  check('validateMachineCode: từ chối sai định dạng', () => {
    assert.strictEqual(validateMachineCode(''), null);
    assert.strictEqual(validateMachineCode('TEST-0000'), null);
    assert.strictEqual(validateMachineCode('TEST-0000-0000-000!'), null);
    assert.strictEqual(validateMachineCode('TEST-0000-0000-00000'), null);
  });

  // ---- Nhóm 2: HTTP qua máy chủ thật (bộ nhớ) ----
  const server = await startServer(0);
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    await checkAsync('GET /admin/cap-ma không mã thầy → 401', async () => {
      const r = await fetch(`${base}/admin/cap-ma`);
      assert.strictEqual(r.status, 401);
    });
    await checkAsync('GET /admin/cap-ma có mã thầy → 200 + form', async () => {
      const r = await fetch(`${base}/admin/cap-ma?secret=${TEACHER}`);
      assert.strictEqual(r.status, 200);
      const t = await r.text();
      assert.ok(t.includes('Cấp mã bản quyền'), 'thiếu tiêu đề trang');
      assert.ok(t.includes('name="machineCode"'), 'thiếu ô nhập mã máy');
    });
    await checkAsync('GET /admin có link tới trang cấp mã', async () => {
      const r = await fetch(`${base}/admin?secret=${TEACHER}`);
      assert.strictEqual(r.status, 200);
      const t = await r.text();
      assert.ok(t.includes('/admin/cap-ma'), 'trang quản trị thiếu link cấp mã');
    });
    await checkAsync('POST /admin/cap-ma mã máy đúng → trả mã NHH-… khớp HMAC', async () => {
      const r = await fetch(`${base}/admin/cap-ma`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `secret=${encodeURIComponent(TEACHER)}&machineCode=${encodeURIComponent(MC)}`,
      });
      assert.strictEqual(r.status, 200);
      const t = await r.text();
      assert.ok(t.includes(expectedKey(MC, TEST_SECRET)), 'trang kết quả thiếu mã bản quyền đúng');
    });
    await checkAsync('POST /admin/cap-ma mã máy sai định dạng → báo lỗi, không sinh mã', async () => {
      const r = await fetch(`${base}/admin/cap-ma`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `secret=${encodeURIComponent(TEACHER)}&machineCode=${encodeURIComponent('sai-dinh-dang')}`,
      });
      assert.strictEqual(r.status, 200);
      const t = await r.text();
      assert.ok(t.includes('không đúng định dạng'), 'thiếu thông báo lỗi định dạng');
      assert.ok(!/NHH-([0-9A-F]{4}-){4}[0-9A-F]{4}/.test(t), 'không được sinh mã khi sai định dạng');
    });
    await checkAsync('POST /admin/cap-ma sai mã thầy → 401', async () => {
      const r = await fetch(`${base}/admin/cap-ma`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `secret=sai&machineCode=${encodeURIComponent(MC)}`,
      });
      assert.strictEqual(r.status, 401);
    });

    // ---- Nhóm 3: chưa đặt LICENSE_SECRET ----
    delete process.env.LICENSE_SECRET;
    await checkAsync('Chưa đặt LICENSE_SECRET: GET trang báo rõ tiếng Việt', async () => {
      const r = await fetch(`${base}/admin/cap-ma?secret=${TEACHER}`);
      assert.strictEqual(r.status, 200);
      const t = await r.text();
      assert.ok(t.includes('Chưa đặt LICENSE_SECRET trên máy chủ'), 'thiếu thông báo chưa đặt biến');
    });
    await checkAsync('Chưa đặt LICENSE_SECRET: POST không sinh mã', async () => {
      const r = await fetch(`${base}/admin/cap-ma`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `secret=${encodeURIComponent(TEACHER)}&machineCode=${encodeURIComponent(MC)}`,
      });
      assert.strictEqual(r.status, 200);
      const t = await r.text();
      assert.ok(t.includes('Chưa đặt LICENSE_SECRET trên máy chủ'), 'thiếu thông báo chưa đặt biến');
      assert.ok(!/NHH-([0-9A-F]{4}-){4}[0-9A-F]{4}/.test(t), 'không được sinh mã khi chưa đặt biến');
    });
    process.env.LICENSE_SECRET = TEST_SECRET;
    await checkAsync('Đặt lại LICENSE_SECRET: trang hoạt động lại', async () => {
      const r = await fetch(`${base}/admin/cap-ma`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `secret=${encodeURIComponent(TEACHER)}&machineCode=${encodeURIComponent(MC)}`,
      });
      assert.strictEqual(r.status, 200);
      const t = await r.text();
      assert.ok(t.includes(expectedKey(MC, TEST_SECRET)), 'đặt lại biến xong phải sinh mã lại được');
    });
  } finally {
    server.close();
  }

  console.log(`\nKẾT QUẢ test-license: ${pass} PASS, ${fail} FAIL`);
  if (failures.length) console.log('Các kiểm tra lỗi:\n- ' + failures.join('\n- '));
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error('Lỗi chạy kiểm thử:', e); process.exit(1); });
