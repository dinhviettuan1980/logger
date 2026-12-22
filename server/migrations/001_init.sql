-- Logger: schema ban đầu
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Service được phát hiện tự động (quét repo) hoặc thêm tay.
CREATE TABLE IF NOT EXISTS services (
  id            text PRIMARY KEY,               -- ổn định: "<repo>" hoặc "<repo>/<thư mục con>"
  name          text NOT NULL,                  -- tên hiển thị, cũng là LOGGER_SERVICE
  repo          text,                           -- dinhviettuan1980/<repo>
  path          text,                           -- đường dẫn trên máy đã quét
  language      text,                           -- node | python | java | go
  framework     text,
  logging_lib   text,
  supported     boolean NOT NULL DEFAULT true,  -- có SDK cho ngôn ngữ này chưa
  enabled       boolean NOT NULL DEFAULT false, -- công tắc on/off
  source        text NOT NULL DEFAULT 'scan',   -- scan | manual
  missing       boolean NOT NULL DEFAULT false, -- lần quét gần nhất không thấy nữa
  sdk_info      jsonb,                          -- SDK tự báo: version, host, pid…
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_scan_at  timestamptz,
  last_log_at   timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Khóa API: chỉ lưu SHA-256. Tối đa 2 khóa active mỗi service (kiểm tra ở app).
CREATE TABLE IF NOT EXISTS api_keys (
  id           bigserial PRIMARY KEY,
  service_id   text NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  prefix       text NOT NULL,
  key_hash     text NOT NULL UNIQUE,
  status       text NOT NULL DEFAULT 'active',  -- active | revoked
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);
CREATE INDEX IF NOT EXISTS api_keys_service ON api_keys(service_id);

-- Bản ghi log. Bỏ trùng theo (service_id, id).
CREATE TABLE IF NOT EXISTS logs (
  service_id   text NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  id           uuid NOT NULL,
  ts           timestamptz NOT NULL,            -- thời điểm xảy ra (đã kẹp lệch giờ)
  received_at  timestamptz NOT NULL DEFAULT now(),
  level        text NOT NULL,                   -- trace debug info warn error fatal
  level_num    smallint NOT NULL,               -- 10 20 30 40 50 60
  environment  text,
  host         text,
  logger       text,
  message      text NOT NULL,
  exc_type     text,
  exc_message  text,
  stacktrace   text,
  http_method  text,
  http_path    text,
  http_route   text,
  http_status  smallint,
  request_id   text,
  trace_id     text,
  user_ref     text,
  fingerprint  text,
  attributes   jsonb,
  PRIMARY KEY (service_id, id)
);
CREATE INDEX IF NOT EXISTS logs_ts ON logs (ts DESC);
CREATE INDEX IF NOT EXISTS logs_service_ts ON logs (service_id, ts DESC);
CREATE INDEX IF NOT EXISTS logs_level_ts ON logs (level_num, ts DESC);
CREATE INDEX IF NOT EXISTS logs_fp ON logs (fingerprint, ts DESC) WHERE fingerprint IS NOT NULL;
CREATE INDEX IF NOT EXISTS logs_req ON logs (request_id) WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS logs_msg_trgm ON logs USING gin (message gin_trgm_ops);

CREATE TABLE IF NOT EXISTS audit_log (
  id      bigserial PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT now(),
  action  text NOT NULL,
  target  text,
  detail  jsonb
);

CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
