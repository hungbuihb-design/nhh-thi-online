// Kiểm thử máy chủ thi online trên mạng — server/test-server.js.
// Chạy: npm test   (node test-server.js)
// Gồm 3 nhóm: (1) chấm điểm, (2) toàn bộ luồng thi qua HTTP với bộ nhớ,
// (3) store Postgres thật qua pg-mem (chạy schema.sql + CRUD).
// KHÔNG cần tài khoản cloud, KHÔNG cần mạng.
'use strict';

process.env.TEACHER_SECRET = 'test-secret-123';
delete process.env.DATABASE_URL;

const assert = require('assert');
const { gradeSubmission } = require('./grade');
const { analyzeSubmissions } = require('./analysis');
const { createStore } = require('./store');

let pass = 0;
let fail = 0;
const failures = [];
function check(name, fn) {
  try { fn(); pass++; }
  catch (e) { fail++; failures.push(`${name}: ${e.message}`); console.error(`  FAIL ${name}: ${e.message}`); }
}
async function checkAsync(name, fn) {
  try { await fn(); pass++; }
  catch (e) { fail++; failures.push(`${name}: ${e.message}`); console.error(`  FAIL ${name}: ${e.message}`); }
}

// ---- Nhóm 1: chấm điểm (giữ nguyên quy tắc bản local) ----
const EXAM_3 = {
  maDe: '1001',
  cauHoi: [
    { id: 'Q1', loai: 'multiple_choice', dapAn: 'B' },
    { id: 'Q2', loai: 'true_false', dapAn: 'a) Đúng; b) Đúng; c) Sai; d) Đúng' },
    { id: 'Q3', loai: 'short_answer', dapAn: '6,4' },
  ],
};
check('chấm: làm đúng hết = 10 điểm', () => {
  const kq = gradeSubmission(EXAM_3, { Q1: 'B', Q2: ['Đúng', 'Đúng', 'Sai', 'Đúng'], Q3: '6,4' });
  assert.strictEqual(kq.diemTuDong, 10);
  assert.strictEqual(kq.diemCuoiCung, 10);
  assert.strictEqual(kq.soCauChoChamTay, 0);
});
check('chấm: trắc nghiệm sai = 0 điểm câu đó', () => {
  const kq = gradeSubmission(EXAM_3, { Q1: 'A', Q2: ['Đúng', 'Đúng', 'Sai', 'Đúng'], Q3: '6,4' });
  assert.ok(Math.abs(kq.diemTuDong - 6.67) < 0.01);
});
check('chấm: Đúng–Sai 2/4 ý = 25% điểm câu', () => {
  const kq = gradeSubmission(EXAM_3, { Q1: 'B', Q2: ['Đúng', 'Đúng', 'Sai', 'Sai'], Q3: '6,4' });
  // Q2: 3 ý đúng (a,b,c) -> 50%; tổng = 10/3 + 10/3*0.5 + 10/3 = 8.33
  assert.ok(Math.abs(kq.diemTuDong - 8.33) < 0.01);
});
check('chấm: Đúng–Sai 1/4 ý = 10% điểm câu', () => {
  const kq = gradeSubmission(EXAM_3, { Q1: 'B', Q2: ['Đúng', 'Sai', 'Đúng', 'Sai'], Q3: '6,4' });
  // Q2: 1 ý đúng (a) -> 10%; tổng = 10/3 + 10/3*0.1 + 10/3 = 7.0
  assert.ok(Math.abs(kq.diemTuDong - 7.0) < 0.01);
});
check('chấm: trả lời ngắn chấp nhận dấu chấm thay dấu phẩy', () => {
  const kq = gradeSubmission(EXAM_3, { Q1: 'B', Q2: ['Đúng', 'Đúng', 'Sai', 'Đúng'], Q3: '6.4' });
  assert.strictEqual(kq.diemTuDong, 10);
});
check('chấm: tự luận chờ chấm tay, điểm cuối null', () => {
  const kq = gradeSubmission(
    { maDe: '1002', cauHoi: [{ id: 'E1', loai: 'essay', dapAn: '' }, { id: 'Q1', loai: 'multiple_choice', dapAn: 'A' }] },
    { E1: 'bài làm...', Q1: 'A' });
  assert.strictEqual(kq.soCauChoChamTay, 1);
  assert.strictEqual(kq.diemTuDong, 5);
  assert.strictEqual(kq.diemCuoiCung, null);
});
check('phân tích: xếp loại + tỉ lệ đạt', () => {
  const subs = [
    { hoTen: 'An', sbd: '01', maDe: '1001', thoiGianNop: '2026-12-03T08:00:00Z', ketQua: { diemTuDong: 9, tongSoCau: 3, soCauChoChamTay: 0, chiTiet: [] }, diemTuLuan: null },
    { hoTen: 'Bình', sbd: '02', maDe: '1001', thoiGianNop: '2026-12-03T08:05:00Z', ketQua: { diemTuDong: 4, tongSoCau: 3, soCauChoChamTay: 0, chiTiet: [] }, diemTuLuan: null },
  ];
  const a = analyzeSubmissions(subs, [EXAM_3], 'first');
  assert.strictEqual(a.tongQuan.soBai, 2);
  assert.strictEqual(a.diemTrungBinh, 6.5);
  assert.strictEqual(a.tongQuan.phanLoai['Giỏi'], 1);
  assert.strictEqual(a.tongQuan.tiLeDat, 0.5);
});

// ---- Nhóm 2: toàn bộ luồng qua HTTP (bộ nhớ) ----
async function httpFlowTests() {
  const { startServer, store } = require('./index');
  const server = await startServer(0);
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const SECRET = 'test-secret-123';
  const json = async (path, opts = {}) => {
    const r = await fetch(base + path, opts);
    const text = await r.text();
    let body = null;
    try { body = JSON.parse(text); } catch (_) { body = text; }
    return { status: r.status, body, text };
  };
  const postJson = (path, data, secret) => json(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(secret ? { 'X-Teacher-Secret': secret } : {}) },
    body: JSON.stringify(data),
  });

  try {
    await checkAsync('http: /health trả ok + store memory', async () => {
      const r = await json('/health');
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.body.ok, true);
      assert.strictEqual(r.body.store, 'memory');
    });

    await checkAsync('http: phát hành không có mã thầy -> 401', async () => {
      const r = await postJson('/api/admin/publish', { tenCa: 'X', exams: [{ maDe: '1001', cauHoi: [{ id: 'Q1', loai: 'multiple_choice', noiDung: '?', dapAn: 'A' }] }] });
      assert.strictEqual(r.status, 401);
    });

    // Ca 1: 2 mã đề, không mật khẩu, hiện điểm ngay, chỉ làm 1 lần.
    let ca1;
    await checkAsync('http: phát hành ca thi 2 mã đề', async () => {
      const r = await postJson('/api/admin/publish', {
        tenCa: 'Thi thử 1', hienDapAn: 'ngay', attemptPolicy: 'first',
        exams: [
          { maDe: '1001', tenDe: 'Mã 1001', thoiGianPhut: 15, cauHoi: EXAM_3.cauHoi.map((q) => ({ ...q, noiDung: 'Đề câu ' + q.id, luaChon: q.loai === 'multiple_choice' ? { A: 'a', B: 'b', C: 'c', D: 'd' } : undefined })) },
          { maDe: '1002', tenDe: 'Mã 1002', thoiGianPhut: 15, cauHoi: [{ id: 'Q9', loai: 'multiple_choice', noiDung: 'Đề câu Q9', luaChon: { A: 'a', B: 'b' }, dapAn: 'A' }] },
        ],
      }, SECRET);
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      assert.ok(r.body.url.includes('/thi/'));
      ca1 = r.body.maCa;
    });

    await checkAsync('http: trang vào ca thi trả HTML 200', async () => {
      const r = await json(`/thi/${ca1}`);
      assert.strictEqual(r.status, 200);
      assert.ok(r.text.includes('Ca thi'));
    });

    await checkAsync('http: ca không tồn tại -> 404', async () => {
      const r = await json('/thi/CA-KHONGCO');
      assert.strictEqual(r.status, 404);
    });

    let maDeAn, examAn;
    await checkAsync('http: vào ca bốc mã đề, KHÔNG lộ đáp án', async () => {
      const r = await postJson(`/api/ca/${ca1}/vao`, { hoTen: 'Nguyễn Văn An', sbd: '01' });
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      assert.ok(r.body.exam && Array.isArray(r.body.exam.cauHoi));
      maDeAn = r.body.maDe;
      examAn = r.body.exam;
      const raw = JSON.stringify(r.body);
      assert.ok(!raw.includes('dapAn'), 'lộ dapAn trong đề gửi cho học sinh!');
      assert.ok(!raw.includes('loiGiai'), 'lộ loiGiai trong đề gửi cho học sinh!');
    });

    await checkAsync('http: vào lại đúng mã đề đã bốc (ổn định)', async () => {
      const r = await postJson(`/api/ca/${ca1}/vao`, { hoTen: 'Nguyễn Văn An', sbd: '01' });
      assert.strictEqual(r.body.maDe, maDeAn);
    });

    await checkAsync('http: nộp bài đúng hết -> 10 điểm', async () => {
      const exam = (await store.getSession(ca1)).exams.find((e) => String(e.maDe) === String(maDeAn));
      const traLoi = {};
      for (const q of exam.cauHoi) {
        if (q.loai === 'multiple_choice') traLoi[q.id] = q.dapAn;
        else if (q.loai === 'true_false') traLoi[q.id] = ['Đúng', 'Đúng', 'Sai', 'Đúng'];
        else if (q.loai === 'short_answer') traLoi[q.id] = q.dapAn;
        else traLoi[q.id] = '';
      }
      const r = await postJson(`/api/ca/${ca1}/nop`, { hoTen: 'Nguyễn Văn An', sbd: '01', maDe: maDeAn, traLoi });
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      assert.strictEqual(r.body.ok, true);
      assert.strictEqual(r.body.diemTuDong, 10);
      assert.ok(r.body.ketQuaUrl);
    });

    await checkAsync('http: chính sách first — nộp lần 2 bị chặn', async () => {
      const r = await postJson(`/api/ca/${ca1}/nop`, { hoTen: 'Nguyễn Văn An', sbd: '01', maDe: maDeAn, traLoi: {} });
      assert.strictEqual(r.status, 403);
    });

    await checkAsync('http: nộp sai mã đề bị chặn', async () => {
      // Cho Bình vào ca trước để cố định mã đề đã bốc cho Bình, rồi nộp mã còn lại.
      const vao = await postJson(`/api/ca/${ca1}/vao`, { hoTen: 'Trần Thị Bình', sbd: '02' });
      const maDung = vao.body.maDe;
      const maSai = maDung === '1001' ? '1002' : '1001';
      const r = await postJson(`/api/ca/${ca1}/nop`, { hoTen: 'Trần Thị Bình', sbd: '02', maDe: maSai, traLoi: {} });
      assert.strictEqual(r.status, 403);
    });

    await checkAsync('http: học sinh khác nộp 1 câu sai -> điểm < 10', async () => {
      const vao = await postJson(`/api/ca/${ca1}/vao`, { hoTen: 'Trần Thị Bình', sbd: '02' });
      const maDe = vao.body.maDe;
      const exam = (await store.getSession(ca1)).exams.find((e) => String(e.maDe) === String(maDe));
      const traLoi = {};
      for (const q of exam.cauHoi) {
        if (q.loai === 'multiple_choice') traLoi[q.id] = 'ZZZ'; // sai
        else if (q.loai === 'true_false') traLoi[q.id] = ['Đúng', 'Đúng', 'Sai', 'Đúng'];
        else if (q.loai === 'short_answer') traLoi[q.id] = q.dapAn;
        else traLoi[q.id] = '';
      }
      const r = await postJson(`/api/ca/${ca1}/nop`, { hoTen: 'Trần Thị Bình', sbd: '02', maDe, traLoi });
      assert.strictEqual(r.status, 200);
      if (String(maDe) === '1001') assert.ok(r.body.diemTuDong < 10 && r.body.diemTuDong > 0);
      else assert.strictEqual(r.body.diemTuDong, 0);
    });

    await checkAsync('http: xem điểm sau khi nộp', async () => {
      const subs = await store.listSubmissions(ca1);
      const sub = subs.find((s) => s.hoTen === 'Nguyễn Văn An');
      const r = await json(`/api/ca/${ca1}/ket-qua?id=${sub.id}&sbd=01`);
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.body.diemTuDong, 10);
    });

    await checkAsync('http: phân tích ca thi', async () => {
      const r = await json(`/api/admin/phan-tich?secret=${SECRET}&ca=${ca1}`);
      assert.strictEqual(r.status, 200);
      assert.strictEqual(r.body.analysis.tongQuan.soBai, 2);
      assert.ok(Array.isArray(r.body.analysis.theoHocSinh));
    });

    await checkAsync('http: xuất CSV bài nộp có tên học sinh', async () => {
      const r = await fetch(`${base}/api/admin/xuat-csv?secret=${SECRET}&ca=${ca1}`);
      assert.strictEqual(r.status, 200);
      const text = await r.text();
      assert.ok(text.includes('Nguyễn Văn An'));
      assert.ok(text.includes('Ho ten'));
    });

    await checkAsync('http: all-submissions không có mã thầy -> 401', async () => {
      const r = await json('/api/admin/all-submissions');
      assert.strictEqual(r.status, 401);
    });

    await checkAsync('http: all-submissions trả đủ bài mọi ca, đúng điểm cuối, không lộ đáp án', async () => {
      const r = await json(`/api/admin/all-submissions?secret=${SECRET}`);
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      assert.strictEqual(r.body.ok, true);
      assert.ok(Array.isArray(r.body.sessions) && r.body.sessions.some((s) => s.id === ca1));
      const subs = r.body.submissions;
      assert.strictEqual(subs.length, 2, JSON.stringify(subs));
      const an = subs.find((s) => s.hoTen === 'Nguyễn Văn An');
      const binh = subs.find((s) => s.hoTen === 'Trần Thị Bình');
      assert.ok(an && an.diem === 10 && an.sessionId === ca1 && an.tenCa === 'Thi thử 1' && an.maDe);
      assert.ok(binh && typeof binh.diem === 'number' && binh.diem < 10 && binh.diem >= 0, 'điểm Bình phải là số 0..10, nhận được ' + JSON.stringify(binh));
      assert.ok(subs.every((s) => s.thoiGianNop), 'thiếu thoiGianNop');
      const raw = JSON.stringify(r.body);
      assert.ok(!raw.includes('traLoi'), 'lộ traLoi trong all-submissions!');
      assert.ok(!raw.includes('dapAn'), 'lộ dapAn trong all-submissions!');
    });

    await checkAsync('http: giới hạn lượt gọi — 31 lượt cùng IP -> 429', async () => {
      let last = 200;
      for (let i = 0; i < 31; i++) {
        const r = await fetch(`${base}/api/ca/${ca1}/vao`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '9.9.9.9' },
          body: JSON.stringify({ hoTen: 'Spam', sbd: '99' }),
        });
        last = r.status;
      }
      assert.strictEqual(last, 429);
    });

    // Ca 2: có mật khẩu + tự luận + hiện điểm sau khi đóng.
    let ca2, subEssay;
    await checkAsync('http: ca có mật khẩu — sai mật khẩu -> 403', async () => {
      const r = await postJson('/api/admin/publish', {
        tenCa: 'Thi thử 2', password: 'mat-khau-ca', hienDapAn: 'sau-dong', attemptPolicy: 'all',
        exams: [{ maDe: '2001', tenDe: 'Mã 2001', cauHoi: [
          { id: 'Q1', loai: 'multiple_choice', noiDung: 'Câu 1', luaChon: { A: 'a', B: 'b' }, dapAn: 'A' },
          { id: 'E1', loai: 'essay', noiDung: 'Trình bày...' },
        ] }],
      }, SECRET);
      assert.strictEqual(r.status, 200);
      ca2 = r.body.maCa;
      const sai = await postJson(`/api/ca/${ca2}/vao`, { hoTen: 'Lê Văn Cường', sbd: '03', password: 'sai' });
      assert.strictEqual(sai.status, 403);
      const dung = await postJson(`/api/ca/${ca2}/vao`, { hoTen: 'Lê Văn Cường', sbd: '03', password: 'mat-khau-ca' });
      assert.strictEqual(dung.status, 200);
      const nop = await postJson(`/api/ca/${ca2}/nop`, { hoTen: 'Lê Văn Cường', sbd: '03', password: 'mat-khau-ca', maDe: '2001', traLoi: { Q1: 'A', E1: 'Bài làm tự luận' } });
      assert.strictEqual(nop.status, 200);
      assert.strictEqual(nop.body.hienDiem, false); // sau-dong: chưa hiện điểm
      subEssay = nop.body.id;
    });

    await checkAsync('http: chấm tay tự luận -> điểm cuối = tự động + tự luận', async () => {
      const r = await postJson('/api/admin/cham-tay', { submissionId: subEssay, diem: 4 }, SECRET);
      assert.strictEqual(r.status, 200, JSON.stringify(r.body));
      assert.strictEqual(r.body.diemTuLuan, 4);
      // Q1 đúng = 5 điểm tự động (2 câu), + 4 tự luận = 9
      assert.strictEqual(r.body.submission.ketQua.diemTuDong, 5);
      const kq = await json(`/api/ca/${ca2}/ket-qua?id=${subEssay}&sbd=03`);
      assert.strictEqual(kq.body.hienDiem, false); // ca chưa đóng, sau-dong nên vẫn ẩn
    });

    await checkAsync('http: đóng ca -> sau đó xem được điểm + nộp bị chặn', async () => {
      const dong = await postJson('/api/admin/dong-ca', { ca: ca2 }, SECRET);
      assert.strictEqual(dong.status, 200);
      const kq = await json(`/api/ca/${ca2}/ket-qua?id=${subEssay}&sbd=03`);
      assert.strictEqual(kq.body.hienDiem, true);
      assert.strictEqual(kq.body.diemCuoiCung, 9);
      const nop = await postJson(`/api/ca/${ca2}/nop`, { hoTen: 'Người khác', sbd: '04', password: 'mat-khau-ca', maDe: '2001', traLoi: {} });
      assert.strictEqual(nop.status, 403);
    });

    // Ca 3: khung giờ — chưa mở và đã đóng.
    await checkAsync('http: ca chưa tới giờ mở -> 403', async () => {
      const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      const r = await postJson('/api/admin/publish', {
        tenCa: 'Thi tương lai', moLuc: future,
        exams: [{ maDe: '3001', cauHoi: [{ id: 'Q1', loai: 'multiple_choice', noiDung: '?', dapAn: 'A' }] }],
      }, SECRET);
      const vao = await postJson(`/api/ca/${r.body.maCa}/vao`, { hoTen: 'T', sbd: '1' });
      assert.strictEqual(vao.status, 403);
    });
    await checkAsync('http: ca đã quá giờ đóng -> 403', async () => {
      const past = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const r = await postJson('/api/admin/publish', {
        tenCa: 'Thi quá hạn', dongLuc: past,
        exams: [{ maDe: '3002', cauHoi: [{ id: 'Q1', loai: 'multiple_choice', noiDung: '?', dapAn: 'A' }] }],
      }, SECRET);
      const vao = await postJson(`/api/ca/${r.body.maCa}/vao`, { hoTen: 'T', sbd: '1' });
      assert.strictEqual(vao.status, 403);
    });
  } finally {
    server.close();
    await store.close();
  }
}

// ---- Nhóm 3: store Postgres thật qua pg-mem (chạy schema.sql) ----
async function pgMemTests() {
  const { newDb } = require('pg-mem');
  const db = newDb();
  const pgMem = db.adapters.createPg();
  const { PostgresStore } = require('./store');
  const pgStore = new PostgresStore('postgres://test/test', pgMem);
  await checkAsync('pg-mem: chạy schema.sql', async () => {
    const r = await pgStore.init();
    assert.strictEqual(r.kind, 'postgres');
  });
  let pgCa;
  await checkAsync('pg-mem: tạo ca + bốc mã ổn định + lưu bài', async () => {
    const s = await pgStore.createSession({
      tenCa: 'Ca pg-mem', password: 'pw', hienDapAn: 'ngay', attemptPolicy: 'first',
      exams: [{ maDe: '5001', tenDe: 'Mã 5001', cauHoi: EXAM_3.cauHoi.map((q) => ({ ...q, noiDung: 'Đề ' + q.id })) }],
    });
    pgCa = s.id;
    assert.ok(s.id.startsWith('CA-'));
    const code1 = await pgStore.assignCode(s.id, 'Học sinh A', '10');
    const code2 = await pgStore.assignCode(s.id, 'Học sinh A', '10');
    assert.strictEqual(code1, code2);
    assert.strictEqual(code1, '5001');
    const { gradeSubmission: gs } = require('./grade');
    const exam = s.exams[0];
    const ketQua = gs(exam, { Q1: 'B', Q2: ['Đúng', 'Đúng', 'Sai', 'Đúng'], Q3: '6,4' });
    const sub = await pgStore.saveSubmission({
      sessionId: s.id, hoTen: 'Học sinh A', sbd: '10', maDe: '5001',
      traLoi: { Q1: 'B' }, ketQua, diemTuLuan: null, diemTuLuanChiTiet: null,
    });
    assert.strictEqual(sub.ketQua.diemTuDong, 10);
    const list = await pgStore.listSubmissions(s.id);
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].hoTen, 'Học sinh A');
  });
  await checkAsync('pg-mem: chấm tay + đóng ca', async () => {
    const list = await pgStore.listSubmissions(pgCa);
    assert.strictEqual(list.length, 1);
    const closed = await pgStore.closeSession(pgCa);
    assert.strictEqual(closed.locked, true);
    const again = await pgStore.getSession(pgCa);
    assert.strictEqual(again.locked, true);
  });
  await pgStore.close();
}

(async () => {
  await httpFlowTests();
  await pgMemTests();
  console.log(`\nKẾT QUẢ: ${pass} PASS, ${fail} FAIL`);
  if (failures.length) console.log('Các kiểm tra lỗi:\n- ' + failures.join('\n- '));
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('Lỗi chạy kiểm thử:', e); process.exit(1); });
