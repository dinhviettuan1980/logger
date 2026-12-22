-- Đăng ký qua form: mọi bên (kể cả chính mình) xin đẩy log bằng cùng một quy trình.
-- request_status: NULL (service có sẵn từ quét repo / thêm tay) | pending | changes | rejected | approved
ALTER TABLE services ADD COLUMN IF NOT EXISTS request_status text;
ALTER TABLE services ADD COLUMN IF NOT EXISTS requester jsonb;      -- đơn vị, người liên hệ, liên lạc
ALTER TABLE services ADD COLUMN IF NOT EXISTS request jsonb;        -- nội dung form
ALTER TABLE services ADD COLUMN IF NOT EXISTS track_hash text UNIQUE; -- SHA-256 của mã theo dõi
ALTER TABLE services ADD COLUMN IF NOT EXISTS review_note text;
ALTER TABLE services ADD COLUMN IF NOT EXISTS requested_at timestamptz;
ALTER TABLE services ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;

-- Khóa vừa cấp cho một yêu cầu đã duyệt, chờ bên kia mở trang theo dõi để lấy (một lần).
-- Lấy xong thì xóa khóa thô; quá 7 ngày chưa lấy thì job dọn xóa.
CREATE TABLE IF NOT EXISTS key_reveals (
  service_id  text PRIMARY KEY REFERENCES services(id) ON DELETE CASCADE,
  key_id      bigint NOT NULL,
  raw_key     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revealed_at timestamptz
);
