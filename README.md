# Máy chủ thi online trên mạng — App Ngân hàng Hóa học

Học sinh ở nhà làm bài được, không cần cùng Wi-Fi với máy thầy. Thầy phát hành
ca thi từ App Ngân hàng Hóa học (hoặc script `tools/publish.js`), gửi link ca
thi cho học sinh; bài nộp lưu vào Postgres trên cloud (Neon free tier).

> **Chưa deploy?** Đọc `../DEPLOY-FREE-TIER.md` trước — hướng dẫn từng bước,
> từng cú click (tạo tài khoản Render + Neon, dán code, lấy link thi).

## Chạy thử local (không cần tài khoản cloud nào)

```bash
cd server
npm install
# Không có DATABASE_URL: chạy bằng bộ nhớ (tắt máy là mất dữ liệu — chỉ để thử).
TEACHER_SECRET=thu-nghiem-123 node index.js
# Có Postgres local/cloud: đặt DATABASE_URL rồi chạy (bảng tự tạo khi khởi động).
DATABASE_URL="postgresql://user:pass@host/db?sslmode=require" TEACHER_SECRET=thu-nghiem-123 node index.js
```

Mở `http://localhost:3000/` — trang chủ máy chủ. Phát hành ca thi thử:

```bash
CLOUD_URL=http://localhost:3000 TEACHER_SECRET=thu-nghiem-123 node tools/publish.js tools/sample-exam.json
# -> in ra link ca thi dạng http://localhost:3000/thi/CA-XXXXXX
```

## Kiểm thử tự động

```bash
npm test   # node test-server.js — chấm điểm + toàn bộ luồng thi (bộ nhớ + pg-mem)
```

## API (tóm tắt)

Học sinh:
- `GET /thi/:maCa` — trang vào ca thi.
- `POST /api/ca/:maCa/vao` `{hoTen, sbd, password}` — bốc mã đề (ổn định cho từng học sinh).
- `POST /api/ca/:maCa/nop` `{hoTen, sbd, password, maDe, traLoi}` — nộp bài, chấm tự động.
- `GET /api/ca/:maCa/ket-qua?id=...&sbd=...` — xem điểm (theo thời điểm hiện đáp án của ca).

Thầy (header `X-Teacher-Secret: ...` hoặc `?secret=...`):
- `POST /api/admin/publish` — phát hành ca thi mới.
- `GET /admin?secret=...` — trang quản trị (danh sách ca, bài nộp, chấm tay, đóng ca).
- `GET /admin/cap-ma?secret=...` — trang Cấp mã bản quyền: nhập mã máy khách → sinh mã `NHH-…` để gửi lại cho khách. Cần biến môi trường `LICENSE_SECRET` (khóa thật trong file `LICENSE-SECRET-THAY.txt` ở `app-windows/`); chưa đặt thì trang báo rõ bằng tiếng Việt.
- `GET /api/admin/sessions` · `GET /api/admin/sessions/:id/submissions`
- `GET /api/admin/all-submissions` — TẤT CẢ bài nộp của mọi ca, để app nhập điểm về sổ điểm (mỗi bài chỉ gồm ca thi, tên, SBD, mã đề, điểm cuối, thời gian nộp; không trả đáp án chi tiết / lời giải).
- `GET /api/admin/phan-tich?ca=...&attemptPolicy=...` — phân tích theo câu/chủ đề/học sinh.
- `GET /api/admin/xuat-csv?ca=...` — tải CSV bài nộp (mở bằng Excel).
- `POST /api/admin/cham-tay` `{submissionId, diem}` — chấm tay tự luận.
- `POST /api/admin/dong-ca` `{ca}` — đóng ca (khóa nộp).

## Giới hạn (đọc kỹ)

- Định danh học sinh bằng họ tên + SBD tự khai, KHÔNG phải tài khoản thật.
- Không chống gian lận (không khóa tab, không giám sát màn hình).
- Mật khẩu ca thi chỉ là mật khẩu vào ca; mã thầy (TEACHER_SECRET) mới là
  chìa khóa quản trị — giữ kín, không gửi cho học sinh.
- Gói miễn phí Render ngủ sau 15 phút không có lượt truy cập — mở link ca thi
  trước giờ thi 1–2 phút để máy chủ tỉnh lại (lần truy cập đầu sau khi ngủ
  mất ~30–60 giây).
- Database miễn phí Neon: 0,5 GB, 100 giờ tính toán/tháng — đủ cho vài chục
  học sinh/ca thi thử; hết giờ tính toán thì máy chủ DB tạm dừng tới tháng sau.
