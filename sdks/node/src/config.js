'use strict';
const fs = require('node:fs');
const path = require('node:path');

/** Đọc các biến LOGGER_* từ file .env (app thường nạp dotenv SAU khi SDK đã chạy qua --require). */
function readDotEnvLoggerVars(file) {
  const out = {};
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:export\s+)?(LOGGER_[A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}

function loadConfig(overrides = {}) {
  const fileVars = readDotEnvLoggerVars(process.env.LOGGER_ENV_FILE || path.join(process.cwd(), '.env'));
  const get = (k, d) => {
    const v = overrides[k] ?? process.env[k] ?? fileVars[k];
    return v === undefined || v === '' ? d : v;
  };
  const int = (k, d) => {
    const n = Number.parseInt(get(k, ''), 10);
    return Number.isFinite(n) && n > 0 ? n : d;
  };
  const bool = (k, d) => {
    const v = String(get(k, d)).toLowerCase();
    return !['0', 'false', 'no', 'off'].includes(v);
  };
  const service = get('LOGGER_SERVICE', '');
  return {
    url: String(get('LOGGER_URL', '')).replace(/\/$/, ''),
    apiKey: get('LOGGER_API_KEY', ''),
    service,
    environment: get('LOGGER_ENV', process.env.NODE_ENV || 'development'),
    mode: get('LOGGER_MODE', 'tee') === 'exclusive' ? 'exclusive' : 'tee',
    level: String(get('LOGGER_LEVEL', 'info')).toLowerCase(),
    enabled: bool('LOGGER_ENABLED', true),
    captureStdout: bool('LOGGER_CAPTURE_STDOUT', true),
    captureConsole: bool('LOGGER_CAPTURE_CONSOLE', true),
    captureUncaught: bool('LOGGER_CAPTURE_UNCAUGHT', true),
    batchSize: Math.min(int('LOGGER_BATCH_SIZE', 200), 500),
    flushMs: int('LOGGER_FLUSH_MS', 2000),
    queueMax: int('LOGGER_QUEUE_MAX', 2000),
    timeoutMs: int('LOGGER_TIMEOUT_MS', 5000),
    spoolDir: get('LOGGER_SPOOL_DIR', path.join(require('node:os').tmpdir(), 'tdv-logger', service || 'default')),
    spoolMaxBytes: int('LOGGER_SPOOL_MAX_MB', 50) * 1024 * 1024,
    debug: bool('LOGGER_DEBUG', false),
  };
}

module.exports = { loadConfig, readDotEnvLoggerVars };
