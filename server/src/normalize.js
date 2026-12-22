import crypto from 'node:crypto';

export const LEVELS = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60 };
const ALIASES = {
  verbose: 'debug', log: 'info', notice: 'info', information: 'info',
  warning: 'warn', err: 'error', severe: 'error', critical: 'fatal', crit: 'fatal', panic: 'fatal', emergency: 'fatal', alert: 'fatal',
};
const LIMITS = { message: 8 * 1024, stacktrace: 64 * 1024, attributes: 16 * 1024, short: 512 };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FUTURE_MS = 5 * 60 * 1000;

export function normalizeLevel(v) {
  if (typeof v === 'number') {
    if (v >= 60) return 'fatal';
    if (v >= 50) return 'error';
    if (v >= 40) return 'warn';
    if (v >= 30) return 'info';
    if (v >= 20) return 'debug';
    return 'trace';
  }
  const s = String(v ?? '').trim().toLowerCase();
  if (LEVELS[s]) return s;
  return ALIASES[s] || 'info';
}

const str = (v, max = LIMITS.short) => {
  if (v === undefined || v === null || v === '') return null;
  const s = typeof v === 'string' ? v : String(v);
  return s.length > max ? s.slice(0, max) : s;
};

const truncated = (s, max) => (s && s.length > max ? `${s.slice(0, max)}…[truncated ${s.length - max} chars]` : s);

/** Gom lỗi giống nhau: loại lỗi + vài frame đầu thuộc code ứng dụng, bỏ số dòng. */
export function computeFingerprint({ exc_type, stacktrace, message, logger }) {
  let frames = [];
  if (stacktrace) {
    frames = stacktrace
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^(at\s|File\s")/.test(l)) // Node/Java: "at …", Python: 'File "…", line N, in f'
      .filter((l) => !/node_modules|node:internal|site-packages|dist-packages|<frozen|java\.base\/|^at java\.|^at jdk\.|^at sun\./.test(l))
      .slice(0, 5)
      .map((l) =>
        l
          .replace(/:\d+(:\d+)?(\)?)$/, '$2') // bỏ số dòng/cột của Node
          .replace(/, line \d+/, '') // bỏ số dòng của Python
          .replace(/\(([^():]+\.java):\d+\)/, '($1)') // bỏ số dòng của Java
          .replace(/[^\s("]*[\\/]/g, ''), // chỉ giữ tên file, bỏ thư mục (khác nhau giữa các máy)
      );
  }
  const base = frames.length
    ? `${exc_type || ''}|${frames.join('|')}`
    : `${exc_type || ''}|${logger || ''}|${normalizeMessage(message || '')}`;
  return crypto.createHash('sha1').update(base).digest('hex').slice(0, 16);
}

function normalizeMessage(m) {
  return m
    .slice(0, 300)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
    .replace(/\b0x[0-9a-f]+\b/gi, '<hex>')
    .replace(/\b[0-9a-f]{16,}\b/gi, '<hex>')
    .replace(/\d+/g, '#')
    .replace(/(["'`]).*?\1/g, '<str>');
}

/**
 * Chuẩn hóa một bản ghi theo CONTRACT.md. Trả về { row } hoặc { error }.
 * Trường quá dài bị cắt chứ không bị từ chối.
 */
export function normalizeRecord(r, now = Date.now()) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { error: 'not_an_object' };
  const exc = r.exception && typeof r.exception === 'object' ? r.exception : {};
  const http = r.http && typeof r.http === 'object' ? r.http : {};

  let id = typeof r.id === 'string' && UUID_RE.test(r.id) ? r.id.toLowerCase() : null;
  const warnings = [];
  if (!id) {
    if (r.id !== undefined) return { error: 'invalid_id' };
    id = crypto.randomUUID();
    warnings.push('missing_id');
  }

  let ts = Date.parse(r.ts ?? r.occurred_at ?? '');
  if (Number.isNaN(ts) || ts > now + MAX_FUTURE_MS) ts = now;

  const level = normalizeLevel(r.level);
  const exc_type = str(exc.type);
  const exc_message = str(exc.message, LIMITS.message);
  const stacktrace = truncated(typeof exc.stacktrace === 'string' ? exc.stacktrace : null, LIMITS.stacktrace);

  let message = typeof r.message === 'string' ? r.message : r.message == null ? '' : JSON.stringify(r.message);
  if (!message && (exc_type || exc_message)) message = [exc_type, exc_message].filter(Boolean).join(': ');
  if (!message) return { error: 'missing_message' };
  message = truncated(message, LIMITS.message);

  let attributes = null;
  if (r.attributes && typeof r.attributes === 'object') {
    const json = JSON.stringify(r.attributes);
    attributes = json.length > LIMITS.attributes ? { _truncated: true, preview: json.slice(0, 2000) } : r.attributes;
  }

  const status = Number.parseInt(http.status, 10);
  const row = {
    id,
    ts: new Date(ts).toISOString(),
    level,
    level_num: LEVELS[level],
    environment: str(r.environment, 64),
    host: str(r.host, 255),
    logger: str(r.logger, 255),
    message,
    exc_type,
    exc_message,
    stacktrace,
    http_method: str(http.method, 16),
    http_path: str(http.path, 2048),
    http_route: str(http.route, 512),
    http_status: Number.isFinite(status) && status > 0 && status < 1000 ? status : null,
    request_id: str(r.request_id, 128),
    trace_id: str(r.trace_id, 128),
    user_ref: str(r.user, 255),
    fingerprint: str(r.fingerprint, 64),
    attributes,
  };
  if (!row.fingerprint && row.level_num >= LEVELS.error) row.fingerprint = computeFingerprint(row);
  return { row, warnings, claimedService: typeof r.service === 'string' ? r.service : null };
}

export const ROW_COLUMNS = [
  'id', 'ts', 'level', 'level_num', 'environment', 'host', 'logger', 'message', 'exc_type', 'exc_message', 'stacktrace',
  'http_method', 'http_path', 'http_route', 'http_status', 'request_id', 'trace_id', 'user_ref', 'fingerprint', 'attributes',
];
