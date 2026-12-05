// Trang HTML cho học sinh + trang quản trị — máy chủ cloud (server/views.js).
// Học sinh chỉ nhận câu hỏi đã LƯỢC BỎ đáp án (publicExam): dapAn/loiGiai
// không bao giờ rời máy chủ trước khi nộp bài.
'use strict';

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Câu hỏi gửi cho học sinh: chỉ đề bài + phương án, KHÔNG đáp án, KHÔNG lời giải.
function publicExam(exam) {
  return {
    maDe: String(exam.maDe),
    tenDe: exam.tenDe || '',
    thoiGianPhut: exam.thoiGianPhut || null,
    cauHoi: (exam.cauHoi || []).map((q) => ({
      id: q.id, loai: q.loai, mucDo: q.mucDo || null,
      noiDung: q.noiDung, luaChon: q.luaChon || null,
      bai: q.bai || '', chuong: q.chuong || '',
    })),
  };
}

const CSS = 'body{font-family:system-ui,sans-serif;max-width:720px;margin:24px auto;padding:0 16px;line-height:1.6}h1{font-size:20px}h2{font-size:17px}.q{border:1px solid #ccc;border-radius:8px;padding:12px;margin:12px 0}button{padding:10px 18px;font-size:16px}input,select,textarea{font-size:15px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px;text-align:left;font-size:14px}.note{background:#fff8e1;border:1px solid #f0c040;border-radius:8px;padding:10px}';

function page(title, inner) {
  return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head><body><h1>${esc(title)}</h1>${inner}</body></html>`;
}

function landingPage(host) {
  return page('Thi online — Hóa học (Mr Hưng)',
    `<p>Đây là máy chủ thi online của App Ngân hàng Hóa học.</p>
     <div class="note"><b>Học sinh:</b> thầy sẽ gửi link ca thi dạng <code>${esc(host)}/thi/CA-XXXXXX</code> — mở link, nhập họ tên + số báo danh + mật khẩu ca thi (nếu có) rồi làm bài.</div>
     <p><b>Giáo viên:</b> phát hành ca thi từ App Ngân hàng Hóa học (nút “Phát hành lên mạng” trong tab Thi online) hoặc bằng script <code>server/tools/publish.js</code>, rồi gửi link ca thi cho học sinh. Xem/xuất bài nộp ở trang quản trị <code>/admin?secret=...</code>.</p>
     <p>Trạng thái máy chủ: <a href="/health">/health</a></p>`);
}

// Trang vào ca thi: form họ tên + SBD + mật khẩu, rồi hiện đề (JS gọi API).
function examEntryPage(session, host) {
  const maCa = esc(session.id);
  const khungGio = [session.moLuc ? `Mở: ${esc(session.moLuc)}` : '', session.dongLuc ? `Đóng: ${esc(session.dongLuc)}` : ''].filter(Boolean).join(' · ');
  return page(`Ca thi — ${session.tenCa}`,
    `<p>Ca thi: <b>${esc(session.tenCa)}</b>${khungGio ? ` · ${khungGio}` : ''}</p>
     <p>${session.hienDapAn === 'sau-dong' ? 'Điểm sẽ hiện sau khi ca thi đóng.' : 'Điểm hiện ngay sau khi nộp bài.'}</p>
     <div id="vao">
       <label>Họ và tên: <input id="hoTen" required style="width:60%;padding:8px"></label><br><br>
       <label>Số báo danh: <input id="sbd" style="width:40%;padding:8px"></label><br><br>
       ${session.coMatKhau ? '<label>Mật khẩu ca thi: <input id="pw" type="password" style="padding:8px"></label><br><br>' : ''}
       <button id="btnVao" type="button">Vào làm bài</button>
       <p id="msg"></p>
     </div>
     <div id="de" style="display:none"></div>
     <script>
     let EXAM = null, INFO = null;
     document.getElementById('btnVao').addEventListener('click', async () => {
       const hoTen = document.getElementById('hoTen').value.trim();
       const sbd = document.getElementById('sbd').value.trim();
       const pwEl = document.getElementById('pw');
       const pw = pwEl ? pwEl.value : '';
       const msg = document.getElementById('msg');
       if (!hoTen) { msg.textContent = 'Nhập họ tên trước đã.'; return; }
       msg.textContent = 'Đang vào ca thi...';
       const r = await fetch('/api/ca/${maCa}/vao', { method: 'POST', headers: { 'Content-Type': 'application/json' },
         body: JSON.stringify({ hoTen, sbd, password: pw }) });
       const j = await r.json();
       if (!j.ok) { msg.textContent = 'Lỗi: ' + (j.error || 'không vào được ca thi.'); return; }
       EXAM = j.exam; INFO = { hoTen, sbd, pw };
       document.getElementById('vao').style.display = 'none';
       renderExam();
     });
     function escH(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
     function renderExam() {
       const loaiTen = { multiple_choice: 'Trắc nghiệm', true_false: 'Đúng — Sai', short_answer: 'Trả lời ngắn', essay: 'Tự luận' };
       const qs = EXAM.cauHoi.map((q, idx) => {
         let input = '';
         if (q.loai === 'multiple_choice') {
           input = Object.entries(q.luaChon || {}).map(([k, v]) =>
             '<label><input type="radio" name="' + escH(q.id) + '" value="' + escH(k) + '"> ' + escH(k) + '. ' + escH(v) + '</label><br>').join('');
         } else if (q.loai === 'true_false') {
           input = ['a','b','c','d'].map((y) =>
             '<label>Ý ' + y + ': <select name="' + escH(q.id) + '_' + y + '"><option value="">— chọn —</option><option value="Đúng">Đúng</option><option value="Sai">Sai</option></select></label><br>').join('');
         } else if (q.loai === 'short_answer') {
           input = '<input type="text" name="' + escH(q.id) + '" placeholder="Điền đáp án ngắn" style="width:100%;padding:8px">';
         } else if (q.loai === 'essay') {
           input = '<textarea name="' + escH(q.id) + '" rows="4" style="width:100%" placeholder="Trình bày bài làm (thầy chấm tay sau)"></textarea>';
         }
         return '<div class="q"><b>Câu ' + (idx + 1) + ' (' + (loaiTen[q.loai] || q.loai) + ')</b><p>' + escH(q.noiDung) + '</p>' + input + '</div>';
       }).join('');
       document.getElementById('de').innerHTML =
         '<h2>' + EXAM.tenDe + '</h2><p>Mã đề: <b>' + EXAM.maDe + '</b>' + (EXAM.thoiGianPhut ? ' · Thời gian: ' + EXAM.thoiGianPhut + ' phút' : '') + ' · ' + EXAM.cauHoi.length + ' câu</p>' +
         '<form id="f">' + qs + '<button type="submit">Nộp bài</button></form><p id="msg2"></p>';
       document.getElementById('de').style.display = 'block';
       document.getElementById('f').addEventListener('submit', async (e) => {
         e.preventDefault();
         const fd = new FormData(e.target);
         const traLoi = {};
         EXAM.cauHoi.forEach((q) => {
           if (q.loai === 'true_false') traLoi[q.id] = ['a','b','c','d'].map((y) => fd.get(q.id + '_' + y) || '');
           else traLoi[q.id] = fd.get(q.id) || '';
         });
         const r = await fetch('/api/ca/${maCa}/nop', { method: 'POST', headers: { 'Content-Type': 'application/json' },
           body: JSON.stringify({ hoTen: INFO.hoTen, sbd: INFO.sbd, password: INFO.pw, maDe: EXAM.maDe, traLoi }) });
         const j = await r.json();
         document.getElementById('msg2').textContent = j.ok ? (j.message + (j.ketQuaUrl ? ' Xem điểm: ' + j.ketQuaUrl : '')) : ('Lỗi: ' + (j.error || 'không nộp được bài.'));
       });
     }
     </script>`);
}

// Trang quản trị đơn giản cho thầy (đã kiểm tra mã thầy ở phía máy chủ).
function adminPage(sessions, detail) {
  const rows = (sessions || []).map((s) =>
    `<tr><td><a href="/admin?secret=SECRET_URL&ca=${esc(s.id)}">${esc(s.id)}</a></td><td>${esc(s.tenCa)}</td><td>${esc(s.trangThai || '')}</td><td>${(s.maDe || []).join(', ')}</td><td>${esc(s.createdAt || '')}</td></tr>`).join('');
  let inner = `<h2>Danh sách ca thi</h2>
    <table><tr><th>Mã ca</th><th>Tên ca</th><th>Trạng thái</th><th>Mã đề</th><th>Tạo lúc</th></tr>${rows || '<tr><td colspan="5">Chưa có ca thi nào.</td></tr>'}</table>
    <p>Phát hành ca mới: từ App Ngân hàng Hóa học (tab Thi online → “Phát hành lên mạng”) hoặc script <code>server/tools/publish.js</code>.</p>
    <p><a href="/admin/cap-ma?secret=<redacted>">Cấp mã bản quyền cho khách</a> (khách gửi mã máy, thầy sinh mã NHH-… gửi lại).</p>
    <h2>Phát hành ca thi thử mẫu</h2>
    <p>Ca thi thử “Thi thử — Hóa 10 Bài 15 (2 mã)”: 2 mã đề × 3 câu, 15 phút, không mật khẩu ca. Bấm nút dưới đây để phát hành ngay, link ca thi sẽ hiện ra để thầy gửi cho học sinh.</p>
    <button id="btnPublishSample" type="button">Phát hành ca thi thử mẫu</button>
    <p id="publishMsg"></p>
    <script>
    const SAMPLE_EXAM = {"attemptPolicy":"first","dongLuc":null,"exams":[{"cauHoi":[{"dapAn":"B","id":"THI-1001-01","loai":"multiple_choice","luaChon":{"A":"+4","B":"+6","C":"-2","D":"0"},"noiDung":"Số oxi hóa của sulfur (S) trong H2SO4 là bao nhiêu?"},{"dapAn":"a) Đúng; b) Đúng; c) Sai; d) Đúng","id":"THI-1001-02","loai":"true_false","noiDung":"Xét phản ứng Zn + CuSO4 → ZnSO4 + Cu. (a) Zn là chất khử. (b) Cu2+ là chất oxi hóa. (c) Zn bị khử thành Zn2+. (d) Số oxi hóa của Cu giảm từ +2 xuống 0."},{"dapAn":"3","id":"THI-1001-03","loai":"short_answer","noiDung":"Cân bằng phương trình: Fe2O3 + ?CO → 2Fe + 3CO2. Hệ số của CO là bao nhiêu? (Điền số)"}],"maDe":"1001","tenDe":"Thi thử Hóa 10 — Bài 15 (mã 1001)","thoiGianPhut":15},{"cauHoi":[{"dapAn":"C","id":"THI-1002-01","loai":"multiple_choice","luaChon":{"A":"+4","B":"+5","C":"+7","D":"+2"},"noiDung":"Số oxi hóa của Mn trong KMnO4 là bao nhiêu?"},{"dapAn":"A","id":"THI-1002-02","loai":"multiple_choice","luaChon":{"A":"Zn","B":"CuSO4","C":"Cu","D":"ZnSO4"},"noiDung":"Trong phản ứng Zn + CuSO4 → ZnSO4 + Cu, chất khử là chất nào?"},{"dapAn":"6,4","id":"THI-1002-03","loai":"short_answer","noiDung":"Cho 6,5 gam Zn phản ứng hoàn toàn với dung dịch CuSO4 dư. Khối lượng Cu thu được là bao nhiêu gam? (Điền số, vd 6,4)"}],"maDe":"1002","tenDe":"Thi thử Hóa 10 — Bài 15 (mã 1002)","thoiGianPhut":15}],"hienDapAn":"ngay","moLuc":null,"password":"","tenCa":"Thi thử — Hóa 10 Bài 15 (2 mã)"};
    document.getElementById("btnPublishSample").addEventListener("click", async () => {
      const secret = new URLSearchParams(location.search).get("secret") || "";
      const msg = document.getElementById("publishMsg");
      msg.textContent = "Đang phát hành...";
      try {
        const r = await fetch("/api/admin/publish", { method: "POST", headers: { "Content-Type": "application/json", "X-Teacher-Secret": secret }, body: JSON.stringify(SAMPLE_EXAM) });
        const j = await r.json();
        if (!j.ok) { msg.textContent = "Lỗi: " + (j.error || r.status); return; }
        msg.innerHTML = 'Đã phát hành! Mã ca: <b>' + j.maCa + '</b> — Link ca thi (gửi cho học sinh): <a href="' + j.url + '">' + j.url + '</a> — Mã đề: ' + (j.maDe || []).join(', ');
      } catch (e) { msg.textContent = "Lỗi: " + e.message; }
    });
    </script>`;
  if (detail) {
    const s = detail.session;
    const subs = detail.submissions || [];
    const subRows = subs.map((x) =>
      `<tr><td>${esc(x.hoTen)}</td><td>${esc(x.sbd)}</td><td>${esc(x.maDe)}</td><td>${esc(x.thoiGianNop)}</td><td>${x.ketQua ? x.ketQua.diemTuDong : ''}</td><td>${x.diemTuLuan == null ? '' : x.diemTuLuan}</td><td>${esc(x.id)}</td></tr>`).join('');
    inner += `<h2>Ca ${esc(s.id)} — ${esc(s.tenCa)}</h2>
      <p>Trạng thái: <b>${({ closed: 'Đã đóng', open: 'Đang mở', 'not-yet': 'Chưa mở', ended: 'Đã hết giờ' })[s.trangThai] || esc(s.trangThai || '')}</b> · Chính sách lần làm: ${esc(s.attemptPolicy || 'first')} · Hiện đáp án: ${esc(s.hienDapAn || 'ngay')}</p>
      <p><a href="/api/admin/xuat-csv?secret=SECRET_URL&ca=${esc(s.id)}">Tải CSV bài nộp</a> · <a href="/api/admin/phan-tich?secret=SECRET_URL&ca=${esc(s.id)}">Xem phân tích (JSON)</a></p>
      ${s.trangThai === 'closed' || s.trangThai === 'ended' ? '<p><b>Ca đã đóng.</b> Học sinh không vào làm hay nộp bài được nữa.</p>' : `<form method="POST" action="/api/admin/dong-ca" style="display:inline">
        <input type="hidden" name="secret" value="SECRET_RAW"><input type="hidden" name="ca" value="${esc(s.id)}">
        <button type="submit">Đóng ca</button></form>`}
      <h3>Bài nộp (${subs.length})</h3>
      <table><tr><th>Họ tên</th><th>SBD</th><th>Mã đề</th><th>Thời gian nộp</th><th>Điểm tự động</th><th>Điểm tự luận</th><th>ID bài</th></tr>${subRows || '<tr><td colspan="7">Chưa có bài nộp.</td></tr>'}</table>
      <h3>Chấm tay tự luận</h3>
      <form method="POST" action="/api/admin/cham-tay">
        <input type="hidden" name="secret" value="SECRET_RAW">
        <label>ID bài nộp: <input name="submissionId" required style="width:320px;padding:6px"></label><br><br>
        <label>Điểm tự luận (tổng, thang 10 của cả bài): <input name="diem" required style="padding:6px"></label>
        <button type="submit">Chấm</button></form>
      <p><i>Chấm tay theo từng câu: dùng API <code>POST /api/admin/cham-tay</code> với JSON <code>{"submissionId": "...", "diem": {"&lt;mã câu&gt;": điểm}}</code> và header <code>X-Teacher-Secret</code>.</i></p>`;
  }
  return page('Quản trị thi online', inner);
}

// Trang cấp mã bản quyền cho khách (thầy mở bằng mã thầy).
// opts: { configured (đã đặt LICENSE_SECRET chưa), machineCode, licenseKey, error }
function licensePage(opts) {
  const o = opts || {};
  let inner = `<p><a href="/admin?secret=<redacted>">← Quay lại trang quản trị</a></p>
    <p>Khách gửi <b>Mã máy</b> (dạng <code>XXXX-XXXX-XXXX-XXXX</code>, xem trong app của khách ở Cài đặt → Bản quyền). Thầy nhập mã máy vào ô dưới đây, bấm <b>Sinh mã bản quyền</b> rồi copy mã <code>NHH-…</code> gửi lại cho khách. Mã của máy nào chỉ mở được máy đó.</p>`;
  if (!o.configured) {
    inner += `<div class="note"><b>Chưa đặt LICENSE_SECRET trên máy chủ</b> — thầy thêm biến này trên Render rồi thử lại: Render Dashboard → service nhh-thi-online → Environment → Add Environment Variable, KEY = <code>LICENSE_SECRET</code>, VALUE = khóa thật trong file LICENSE-SECRET-THAY.txt → Save, rebuild, and deploy.</div>`;
  }
  inner += `<form method="POST" action="/admin/cap-ma">
      <input type="hidden" name="secret" value="SECRET_RAW">
      <label>Mã máy khách: <input name="machineCode" required style="width:320px;padding:8px" placeholder="XXXX-XXXX-XXXX-XXXX" value="${esc(o.machineCode || '')}"></label><br><br>
      <button type="submit">Sinh mã bản quyền</button></form>`;
  if (o.error) inner += `<p><b>Lỗi:</b> ${esc(o.error)}</p>`;
  if (o.licenseKey) {
    inner += `<h2>Mã bản quyền cho máy ${esc(o.machineCode || '')}</h2>
      <p style="font-size:22px"><code id="licKey">${esc(o.licenseKey)}</code></p>
      <button id="btnCopy" type="button">Sao chép mã</button>
      <p id="copyMsg"></p>
      <script>
      document.getElementById("btnCopy").addEventListener("click", async () => {
        const t = document.getElementById("licKey").textContent;
        const m = document.getElementById("copyMsg");
        try { await navigator.clipboard.writeText(t); m.textContent = "Đã sao chép."; }
        catch (e) { m.textContent = "Không sao chép tự động được — bôi đen mã rồi copy tay."; }
      });
      </script>`;
  }
  return page('Cấp mã bản quyền', inner);
}

module.exports = { esc, publicExam, page, landingPage, examEntryPage, adminPage, licensePage };
