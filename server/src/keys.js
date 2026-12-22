import crypto from 'node:crypto';
import { q, audit } from './db.js';

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const MAX_ACTIVE_KEYS = 2;

export function hashKey(key) {
  return crypto.createHash('sha256').update(key).digest('hex');
}

function randomBase62(len) {
  const out = [];
  while (out.length < len) {
    for (const b of crypto.randomBytes(len)) {
      if (b < 248 && out.length < len) out.push(ALPHABET[b % 62]); // bỏ 248..255 để không lệch phân bố
    }
  }
  return out.join('');
}

/** Tạo khóa mới. Trả về khóa thô — chỉ lần này, DB chỉ giữ hash. */
export async function createKey(serviceId) {
  const active = await q("SELECT count(*)::int AS n FROM api_keys WHERE service_id=$1 AND status='active'", [serviceId]);
  if (active.rows[0].n >= MAX_ACTIVE_KEYS) {
    const err = new Error(`Service đã có ${MAX_ACTIVE_KEYS} khóa active; thu hồi một khóa trước khi tạo khóa mới.`);
    err.statusCode = 409;
    throw err;
  }
  const key = `lgk_${randomBase62(40)}`;
  const { rows } = await q(
    'INSERT INTO api_keys(service_id, prefix, key_hash) VALUES ($1,$2,$3) RETURNING id, prefix, status, created_at',
    [serviceId, key.slice(0, 12), hashKey(key)],
  );
  invalidateKeyCache();
  await audit('key.create', serviceId, { key_id: rows[0].id, prefix: rows[0].prefix });
  return { ...rows[0], key };
}

export async function revokeKey(keyId) {
  const { rows } = await q(
    "UPDATE api_keys SET status='revoked', revoked_at=now() WHERE id=$1 AND status='active' RETURNING id, service_id, prefix",
    [keyId],
  );
  invalidateKeyCache();
  if (rows[0]) await audit('key.revoke', rows[0].service_id, { key_id: rows[0].id, prefix: rows[0].prefix });
  return rows[0] || null;
}

// Cache xác thực: tránh một truy vấn DB cho mỗi lô log. Xóa ngay khi admin đổi gì đó.
const cache = new Map(); // hash -> { at, value }
const TTL_MS = 30_000;
const lastUsedWritten = new Map(); // keyId -> ms

export function invalidateKeyCache() {
  cache.clear();
}

/** Trả về { keyId, serviceId, serviceName, enabled } hoặc null. */
export async function authenticate(rawKey) {
  if (!rawKey || typeof rawKey !== 'string' || !rawKey.startsWith('lgk_') || rawKey.length > 100) return null;
  const h = hashKey(rawKey);
  const hit = cache.get(h);
  let value;
  if (hit && Date.now() - hit.at < TTL_MS) {
    value = hit.value;
  } else {
    const { rows } = await q(
      `SELECT k.id AS key_id, s.id AS service_id, s.name, s.enabled
         FROM api_keys k JOIN services s ON s.id = k.service_id
        WHERE k.key_hash=$1 AND k.status='active'`,
      [h],
    );
    value = rows[0] ? { keyId: rows[0].key_id, serviceId: rows[0].service_id, serviceName: rows[0].name, enabled: rows[0].enabled } : null;
    cache.set(h, { at: Date.now(), value });
  }
  if (value) {
    const last = lastUsedWritten.get(value.keyId) || 0;
    if (Date.now() - last > 60_000) {
      lastUsedWritten.set(value.keyId, Date.now());
      q('UPDATE api_keys SET last_used_at=now() WHERE id=$1', [value.keyId]).catch(() => {});
    }
  }
  return value;
}
