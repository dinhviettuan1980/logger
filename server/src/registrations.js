// Đăng ký qua form: công khai (không cần đăng nhập admin), mỗi yêu cầu có một mã theo dõi bí mật.
import crypto from 'node:crypto';
import { q, audit } from './db.js';
import { config } from './config.js';
import { createKey, hashKey, invalidateKeyCache } from './keys.js';
import { buildKit } from './kit.js';
import { sdkTarball } from './tarball.js';

const LANGS = ['node', 'python', 'java', 'go', 'other'];
const LEVELS = ['trace', 'debug', 'info', 'warn', 'error'];
const httpError = (code, message) => Object.assign(new Error(message), { statusCode: code });
const slug = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const text = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Kiểm tra và làm sạch nội dung form. */
function cleanForm(b = {}) {
  const f = {
    org: text(b.org, 120),
    contact: text(b.contact, 120),
    contact_info: text(b.contact_info, 200),
    service_name: text(b.service_name, 80),
    description: text(b.description, 1000),
    language: LANGS.includes(b.language) ? b.language : '',
    framework: text(b.framework, 40).toLowerCase(),
    logging_lib: text(b.logging_lib, 40),
    environment: text(b.environment, 32) || 'production',
    level: LEVELS.includes(b.level) ? b.level : 'info',
    mode: b.mode === 'exclusive' ? 'exclusive' : 'tee',
    volume_per_day: text(String(b.volume_per_day ?? ''), 32),
    host: text(b.host, 120),
  };
  const missing = ['org', 'contact', 'service_name', 'language'].filter((k) => !f[k]);
  if (missing.length) throw httpError(400, `Thiếu: ${missing.join(', ')}`);
  if (!slug(f.service_name)) throw httpError(400, 'Tên service phải có chữ hoặc số');
  return f;
}

// Giới hạn tần suất gửi form theo IP (đủ cho mạng nội bộ).
const hits = new Map();
function rateLimit(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 3600_000);
  if (list.length >= 20) throw httpError(429, 'Gửi quá nhiều yêu cầu, thử lại sau.');
  list.push(now);
  hits.set(ip, list);
}

async function byToken(token) {
  if (!token || typeof token !== 'string' || token.length > 100) throw httpError(404, 'Không tìm thấy yêu cầu');
  const { rows } = await q('SELECT * FROM services WHERE track_hash=$1', [hashKey(token)]);
  if (!rows[0]) throw httpError(404, 'Không tìm thấy yêu cầu');
  return rows[0];
}

async function uniqueId(base) {
  for (let i = 1; i < 100; i++) {
    const id = i === 1 ? base : `${base}-${i}`;
    const { rowCount } = await q('SELECT 1 FROM services WHERE id=$1', [id]);
    if (!rowCount) return id;
  }
  throw httpError(409, 'Tên service đã có quá nhiều bản trùng');
}

function publicView(s) {
  return {
    id: s.id,
    name: s.name,
    status: s.request_status,
    enabled: s.enabled,
    review_note: s.review_note,
    requested_at: s.requested_at,
    reviewed_at: s.reviewed_at,
    last_log_at: s.last_log_at,
    connected: !!s.last_log_at && s.request_status === 'approved',
    request: { ...s.request, ...s.requester },
  };
}

/** Duyệt: bật service, cấp khóa, giữ khóa thô chờ bên kia lấy một lần. Dùng chung cho admin API. */
export async function approve(service, note) {
  await q("UPDATE services SET request_status='approved', enabled=true, review_note=$2, reviewed_at=now(), updated_at=now() WHERE id=$1",
    [service.id, note || null]);
  const active = await q("SELECT count(*)::int AS n FROM api_keys WHERE service_id=$1 AND status='active'", [service.id]);
  if (active.rows[0].n === 0) await stashNewKey(service.id);
  invalidateKeyCache();
  await audit('request.approve', service.id, { note });
}

/** Tạo khóa mới và để trang theo dõi hiện nó một lần (dùng khi duyệt hoặc khi admin xoay khóa). */
export async function stashNewKey(serviceId) {
  const k = await createKey(serviceId);
  await q(`INSERT INTO key_reveals(service_id, key_id, raw_key) VALUES ($1,$2,$3)
           ON CONFLICT (service_id) DO UPDATE SET key_id=EXCLUDED.key_id, raw_key=EXCLUDED.raw_key, created_at=now(), revealed_at=NULL`,
    [serviceId, k.id, k.key]);
  return k;
}

export default async function registrationRoutes(app) {
  app.get('/sdk/tdv-logger.tgz', async (_req, reply) => {
    reply.header('content-type', 'application/gzip').header('content-disposition', 'attachment; filename="tdv-logger.tgz"');
    return sdkTarball(config.sdkDir);
  });

  // Gửi form → service mới ở trạng thái Chờ duyệt + mã theo dõi (chỉ trả về một lần).
  app.post('/api/v1/registrations', async (req, reply) => {
    rateLimit(req.ip);
    const f = cleanForm(req.body);
    const id = await uniqueId(slug(f.service_name));
    const token = crypto.randomBytes(18).toString('base64url');
    const requester = { org: f.org, contact: f.contact, contact_info: f.contact_info };
    const { org, contact, contact_info, ...request } = f;
    await q(
      `INSERT INTO services (id, name, repo, language, framework, logging_lib, supported, enabled, source,
                             request_status, requester, request, track_hash, requested_at)
       VALUES ($1,$1,$2,$3,$4,$5,$6,false,'form','pending',$7,$8,$9,now())`,
      [id, null, f.language, f.framework || null, f.logging_lib || null, ['node', 'python'].includes(f.language),
        JSON.stringify(requester), JSON.stringify(request), hashKey(token)],
    );
    await audit('request.create', id, { org: f.org, ip: req.ip });
    return reply.code(201).send({ id, token });
  });

  // Mã theo dõi đi trong header x-track-token (không nằm trong URL → không vào log truy cập).
  app.get('/api/v1/registration', async (req) => {
    const s = await byToken(req.headers['x-track-token']);
    const view = publicView(s);
    if (s.request_status === 'approved') {
      const r = await q('SELECT raw_key IS NOT NULL AS available, revealed_at FROM key_reveals WHERE service_id=$1', [s.id]);
      view.key = r.rows[0] || { available: false, revealed_at: null };
      view.kit = buildKit(s, null, view.key.revealed_at);
    }
    return view;
  });

  // Sửa form (khi đang chờ duyệt hoặc được yêu cầu sửa) → quay lại Chờ duyệt.
  app.put('/api/v1/registration', async (req) => {
    const s = await byToken(req.headers['x-track-token']);
    if (!['pending', 'changes'].includes(s.request_status)) throw httpError(409, 'Yêu cầu đã được xử lý, không sửa được nữa.');
    const f = cleanForm(req.body);
    const requester = { org: f.org, contact: f.contact, contact_info: f.contact_info };
    const { org, contact, contact_info, ...request } = f;
    await q(`UPDATE services SET request_status='pending', requester=$2, request=$3, language=$4, framework=$5, logging_lib=$6,
             supported=$7, requested_at=now(), updated_at=now() WHERE id=$1`,
      [s.id, JSON.stringify(requester), JSON.stringify(request), f.language, f.framework || null, f.logging_lib || null,
        ['node', 'python'].includes(f.language)]);
    await audit('request.update', s.id);
    return publicView((await q('SELECT * FROM services WHERE id=$1', [s.id])).rows[0]);
  });

  // Lấy khóa — một lần. Sau đó khóa thô bị xóa khỏi DB.
  app.post('/api/v1/registration/key', async (req) => {
    const s = await byToken(req.headers['x-track-token']);
    const { rows } = await q(
      `WITH old AS (SELECT service_id, raw_key FROM key_reveals WHERE service_id=$1 AND raw_key IS NOT NULL FOR UPDATE)
       UPDATE key_reveals k SET raw_key=NULL, revealed_at=now() FROM old WHERE k.service_id=old.service_id
       RETURNING old.raw_key AS key`,
      [s.id],
    );
    if (!rows[0]?.key) throw httpError(410, 'Khóa đã được lấy rồi. Nếu bị mất, liên hệ quản trị Logger để cấp khóa mới.');
    await audit('key.reveal', s.id, { ip: req.ip });
    return { key: rows[0].key, kit: buildKit(s, rows[0].key) };
  });
}

/** Khóa thô chưa ai lấy sau 7 ngày thì xóa (gọi từ job dọn). */
export async function purgeStaleReveals() {
  await q("UPDATE key_reveals SET raw_key=NULL WHERE raw_key IS NOT NULL AND created_at < now() - interval '7 days'");
}
