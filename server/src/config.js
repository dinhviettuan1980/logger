import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_DIR = path.resolve(here, '..');
export const REPO_DIR = path.resolve(SERVER_DIR, '..');

// Đọc server/.env (nếu có) mà không cần thư viện dotenv. Biến môi trường thật được ưu tiên.
function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (!(k in process.env)) process.env[k] = v;
  }
}
loadDotEnv(path.join(SERVER_DIR, '.env'));

const env = process.env;
const int = (v, d) => (v === undefined || v === '' ? d : Number.parseInt(v, 10));
const expandHome = (p) => (p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p);

export const config = {
  host: env.HOST || '127.0.0.1',
  port: int(env.PORT, 8060),
  databaseUrl: env.DATABASE_URL || 'postgres://postgres@localhost:5432/logger',
  // Để trống: admin API không cần đăng nhập (chỉ dùng khi bind 127.0.0.1 hoặc đứng sau SSO).
  adminToken: env.ADMIN_TOKEN || '',
  // URL mà service dùng để gửi log (đưa vào đoạn cấu hình mẫu).
  publicUrl: (env.PUBLIC_URL || `http://localhost:${int(env.PORT, 8060)}`).replace(/\/$/, ''),
  // Thư mục SDK trên máy chạy service (đưa vào đoạn cấu hình mẫu).
  sdkDir: expandHome(env.SDK_DIR || path.join(REPO_DIR, 'sdks')),
  scanRoots: (env.SCAN_ROOTS || os.homedir()).split(',').map((s) => expandHome(s.trim())).filter(Boolean),
  githubOwner: env.GITHUB_OWNER ?? 'dinhviettuan1980',
  retention: {
    debugDays: int(env.RETENTION_DEBUG_DAYS, 3), // trace + debug
    infoDays: int(env.RETENTION_INFO_DAYS, 7),
    allDays: int(env.RETENTION_DAYS, 30), // warn, error, fatal
  },
  maxRecordsPerBatch: 500,
  bodyLimitBytes: 5 * 1024 * 1024,
};
