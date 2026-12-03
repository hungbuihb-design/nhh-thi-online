-- Lược đồ CSDL thi online trên mạng — App Ngân hàng Hóa học (server/schema.sql).
-- Chạy 1 lần khi tạo database (Neon free tier hoặc Supabase free tier).
-- Nguyên tắc: MỌI dữ liệu thi (ca thi, mã đề, bài nộp) nằm trong Postgres,
-- KHÔNG nằm trên ổ đĩa máy chủ web (máy chủ miễn phí không có ổ đĩa bền:
-- Render free không có persistent disk, khởi động lại là mất file local).
-- JSON (câu hỏi, trả lời, kết quả chấm) lưu dạng TEXT chứa chuỗi JSON để
-- chạy giống nhau trên Postgres thật và trên pg-mem khi kiểm thử; app không
-- truy vấn bên trong JSON bằng SQL nên không cần JSONB.
-- Chạy: psql "$DATABASE_URL" -f schema.sql
-- (hoặc dán vào SQL Editor của Neon/Supabase).

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,               -- mã ca công khai, vd CA-K7M2Q9
  ten_ca TEXT NOT NULL,
  password_hash TEXT NOT NULL DEFAULT '', -- sha256(mật khẩu ca thi), '' = không mật khẩu
  mo_luc TIMESTAMPTZ,                -- NULL = mở ngay khi phát hành
  dong_luc TIMESTAMPTZ,              -- NULL = không giới hạn giờ đóng
  hien_dap_an TEXT NOT NULL DEFAULT 'ngay', -- 'ngay' | 'sau-dong'
  attempt_policy TEXT NOT NULL DEFAULT 'first', -- 'first' | 'best' | 'last' | 'all'
  locked BOOLEAN NOT NULL DEFAULT FALSE,       -- true = thầy đã đóng ca
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS exams (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  ma_de TEXT NOT NULL,
  ten_de TEXT NOT NULL DEFAULT '',
  thoi_gian_phut INTEGER,
  cau_hoi TEXT NOT NULL,             -- JSON: [{ id, loai, mucDo, noiDung, luaChon, dapAn, loiGiai, bai, chuong }]
  PRIMARY KEY (session_id, ma_de)
);

-- Mã đề đã bốc cho từng học sinh trong 1 ca (ổn định: vào lại vẫn đúng mã cũ,
-- khác bản local — bản local tải lại trang là bốc lại mã khác).
CREATE TABLE IF NOT EXISTS assignments (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  ho_ten TEXT NOT NULL,
  sbd TEXT NOT NULL DEFAULT '',
  ma_de TEXT NOT NULL,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (session_id, ho_ten, sbd)
);

CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,               -- uuid
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  ho_ten TEXT NOT NULL,
  sbd TEXT NOT NULL DEFAULT '',
  ma_de TEXT NOT NULL,
  thoi_gian_nop TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  tra_loi TEXT NOT NULL DEFAULT '{}',          -- JSON: { [questionId]: đáp án }
  ket_qua TEXT NOT NULL DEFAULT '{}',          -- JSON: kết quả gradeSubmission
  diem_tu_luan NUMERIC,                        -- NULL = chưa chấm tay
  diem_tu_luan_chi_tiet TEXT                   -- JSON hoặc NULL
);

CREATE INDEX IF NOT EXISTS idx_submissions_session ON submissions(session_id);
CREATE INDEX IF NOT EXISTS idx_exams_session ON exams(session_id);
