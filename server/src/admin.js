import crypto from 'node:crypto';
import { q, audit } from './db.js';
import { config } from './config.js';
import { scan } from './scanner.js';
import { createKey, revokeKey, invalidateKeyCache } from './keys.js';
import { buildSnippet } from './snippet.js';
import { approve, stashNewKey } from './registrations.js';
import { LEVELS } from './normalize.js';

const SERVICE_FIELDS = ['name', 'repo', 'path', 'language', 'framework', 'logging_lib', 'supported'];

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function readCookie(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

const httpError = (code, message) => Object.assign(new Error(message), { statusCode: code });

/** Ghi kết quả quét vào DB. Service trong các gốc đã quét mà không còn thấy thì đánh dấu missing. */
export async function upsertDiscovered(services, roots) {
  let added = 0;
  for (const s of services) {
    const r = await q(
      `INSERT INTO services (id, name, repo, path, language, framework, logging_lib, supported, source, last_scan_at, missing)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'scan',now(),false)
       ON CONFLICT (id) DO UPDATE SET repo=EXCLUDED.repo, path=EXCLUDED.path, language=EXCLUDED.language,
         framework=EXCLUDED.framework, logging_lib=EXCLUDED.logging_lib, supported=EXCLUDED.supported,
         last_scan_at=now(), missing=false, updated_at=now()
       RETURNING (xmax = 0) AS inserted`,
      [s.id, s.name, s.repo, s.path, s.language, s.framework, s.logging_lib, s.supported],
    );
    if (r.rows[0].inserted) added++;
  }
  const ids = services.map((s) => s.id);
  const missing = await q(
    `UPDATE services SET missing=true, updated_at=now()
      WHERE source='scan' AND NOT (id = ANY($1)) AND missing=false
        AND EXISTS (SELECT 1 FROM unnest($2::text[]) r WHERE services.path LIKE r || '%')
      RETURNING id`,
    [ids, roots],
  );
  await audit('scan', null, { roots, found: services.length, added, missing: missing.rowCount });
  return { found: services.length, added, missing: missing.rows.map((r) => r.id) };
}

async function getService(id) {
  const { rows } = await q('SELECT * FROM services WHERE id=$1', [id]);
  if (!rows[0]) throw httpError(404, `Không có service ${id}`);
  return rows[0];
}

export default async function adminRoutes(app) {
  // Đăng nhập admin bằng ADMIN_TOKEN (nếu có cấu hình).
  app.post('/admin/api/login', async (req, reply) => {
    if (!config.adminToken) return { ok: true, auth: 'none' };
    if (!safeEqual(req.body?.token || '', config.adminToken)) return reply.code(401).send({ error: 'bad_token' });
    reply.header('set-cookie', `lg_admin=${encodeURIComponent(config.adminToken)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`);
    return { ok: true };
  });

  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/admin/api/') || req.url.startsWith('/admin/api/login')) return;
    if (!config.adminToken) return;
    const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const token = bearer || readCookie(req, 'lg_admin') || '';
    if (!safeEqual(token, config.adminToken)) return reply.code(401).send({ error: 'admin_auth_required' });
  });

  app.get('/admin/api/me', async () => ({ ok: true, publicUrl: config.publicUrl, scanRoots: config.scanRoots, owner: config.githubOwner }));

  // ---------- Services ----------
  app.get('/admin/api/services', async () => {
    const { rows } = await q(`
      SELECT s.*,
        COALESCE((SELECT json_agg(json_build_object('id', k.id, 'prefix', k.prefix, 'status', k.status,
                  'created_at', k.created_at, 'last_used_at', k.last_used_at) ORDER BY k.id)
                  FROM api_keys k WHERE k.service_id = s.id AND k.status='active'), '[]') AS keys,
        (SELECT count(*)::int FROM logs l WHERE l.service_id = s.id AND l.ts > now() - interval '24 hours') AS logs_24h,
        (SELECT count(*)::int FROM logs l WHERE l.service_id = s.id AND l.ts > now() - interval '24 hours' AND l.level_num >= 50) AS errors_24h
      FROM services s
      ORDER BY s.enabled DESC, s.missing, s.supported DESC, s.repo, s.id`);
    return rows;
  });

  app.post('/admin/api/scan', async (req) => {
    const roots = Array.isArray(req.body?.roots) && req.body.roots.length ? req.body.roots : config.scanRoots;
    const found = scan({ roots, owner: config.githubOwner });
    return upsertDiscovered(found, roots);
  });

  // Nhận kết quả quét từ CLI chạy ở máy khác (server không đọc được ổ đĩa đó).
  app.post('/admin/api/discovery', async (req) => {
    const { roots = [], services = [] } = req.body || {};
    if (!Array.isArray(services)) throw httpError(400, 'services phải là mảng');
    return upsertDiscovered(services.filter((s) => s && typeof s.id === 'string'), roots);
  });

  app.post('/admin/api/services', async (req) => {
    const b = req.body || {};
    const id = String(b.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (!id) throw httpError(400, 'Cần tên service');
    const vals = SERVICE_FIELDS.map((f) => (f === 'name' ? id : f === 'supported' ? ['node', 'python'].includes(b.language) : b[f] ?? null));
    const { rows } = await q(
      `INSERT INTO services (id, ${SERVICE_FIELDS.join(',')}, source) VALUES ($1,${SERVICE_FIELDS.map((_, i) => `$${i + 2}`).join(',')},'manual')
       ON CONFLICT (id) DO NOTHING RETURNING *`,
      [id, ...vals],
    );
    if (!rows[0]) throw httpError(409, `Service ${id} đã tồn tại`);
    await audit('service.create', id, b);
    return rows[0];
  });

  // Công tắc on/off. Bật lần đầu mà chưa có khóa → tự tạo khóa (chỉ trả về lần này).
  app.patch('/admin/api/services/:id', async (req) => {
    const s = await getService(req.params.id);
    const enabled = req.body?.enabled;
    if (typeof enabled !== 'boolean') throw httpError(400, 'Cần { enabled: true|false }');
    if (enabled && s.request_status && s.request_status !== 'approved') {
      await approve(s); // gạt Bật một yêu cầu = duyệt nó
      return { ...(await getService(s.id)), newKey: null };
    }
    await q('UPDATE services SET enabled=$2, updated_at=now() WHERE id=$1', [s.id, enabled]);
    invalidateKeyCache();
    await audit(enabled ? 'service.enable' : 'service.disable', s.id);
    let key = null;
    if (enabled) {
      const k = await q("SELECT count(*)::int AS n FROM api_keys WHERE service_id=$1 AND status='active'", [s.id]);
      if (k.rows[0].n === 0) key = await createKey(s.id);
    }
    return { ...(await getService(s.id)), newKey: key, snippet: key ? buildSnippet(s, key.key) : undefined };
  });

  app.delete('/admin/api/services/:id', async (req) => {
    const s = await getService(req.params.id);
    if (s.source === 'scan' && !s.missing) throw httpError(409, 'Service vẫn còn trong repo; chỉ xóa được service thêm tay hoặc đã biến mất.');
    await q('DELETE FROM services WHERE id=$1', [s.id]);
    invalidateKeyCache();
    await audit('service.delete', s.id);
    return { ok: true };
  });

  // Xét yêu cầu đăng ký: duyệt (= bật + cấp khóa), yêu cầu sửa, hoặc từ chối.
  app.post('/admin/api/services/:id/review', async (req) => {
    const s = await getService(req.params.id);
    const { action, note } = req.body || {};
    if (!s.request_status) throw httpError(400, 'Service này không đến từ form đăng ký');
    if (action === 'approve') await approve(s, note);
    else if (action === 'changes' || action === 'reject') {
      await q('UPDATE services SET request_status=$2, enabled=false, review_note=$3, reviewed_at=now(), updated_at=now() WHERE id=$1',
        [s.id, action === 'reject' ? 'rejected' : 'changes', note || null]);
      invalidateKeyCache();
      await audit(`request.${action}`, s.id, { note });
    } else throw httpError(400, 'action: approve | changes | reject');
    return getService(s.id);
  });

  app.post('/admin/api/services/:id/keys', async (req) => {
    const s = await getService(req.params.id);
    // Service đăng ký qua form: khóa mới cũng hiện (một lần) trên trang theo dõi của bên kia.
    const key = s.track_hash ? await stashNewKey(s.id) : await createKey(s.id);
    return { newKey: key, snippet: buildSnippet(s, key.key) };
  });

  app.delete('/admin/api/keys/:id', async (req) => {
    const r = await revokeKey(Number(req.params.id));
    if (!r) throw httpError(404, 'Không có khóa active này');
    return { ok: true, revoked: r };
  });

  app.get('/admin/api/services/:id/snippet', async (req) => buildSnippet(await getService(req.params.id), null));

  // ---------- Logs ----------
  app.get('/admin/api/logs', async (req) => {
    const p = req.query;
    const where = [];
    const params = [];
    const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
    if (p.service) add('service_id = ANY(?)', String(p.service).split(','));
    if (p.level && LEVELS[p.level]) add('level_num >= ?', LEVELS[p.level]);
    if (p.env) add('environment = ?', p.env);
    if (p.request_id) add('request_id = ?', p.request_id);
    if (p.trace_id) add('trace_id = ?', p.trace_id);
    if (p.fingerprint) add('fingerprint = ?', p.fingerprint);
    if (p.from) add('ts >= ?', new Date(p.from).toISOString());
    if (p.to) add('ts <= ?', new Date(p.to).toISOString());
    if (p.q) {
      const like = `%${String(p.q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      params.push(like);
      const i = params.length;
      where.push(`(message ILIKE $${i} OR exc_type ILIKE $${i} OR exc_message ILIKE $${i} OR logger ILIKE $${i})`);
    }
    if (p.before_ts && p.before_id) {
      params.push(new Date(p.before_ts).toISOString(), p.before_id);
      where.push(`(ts, id) < ($${params.length - 1}, $${params.length}::uuid)`);
    }
    const limit = Math.min(Math.max(Number.parseInt(p.limit, 10) || 100, 1), 500);
    const { rows } = await q(
      `SELECT service_id, id, ts, level, environment, host, logger, left(message, 500) AS message, exc_type,
              http_method, http_path, http_status, request_id, fingerprint
         FROM logs ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY ts DESC, id DESC LIMIT ${limit}`,
      params,
    );
    return { rows, next: rows.length === limit ? { before_ts: rows.at(-1).ts, before_id: rows.at(-1).id } : null };
  });

  app.get('/admin/api/logs/:service/:id', async (req) => {
    const { rows } = await q('SELECT * FROM logs WHERE service_id=$1 AND id=$2::uuid', [req.params.service, req.params.id]);
    if (!rows[0]) throw httpError(404, 'Không có bản ghi');
    return rows[0];
  });

  // Gom nhóm lỗi theo fingerprint (tính trực tiếp; đủ nhanh ở quy mô nội bộ).
  app.get('/admin/api/groups', async (req) => {
    const hours = Math.min(Math.max(Number(req.query.hours) || 24, 1), 24 * 30);
    const params = [hours];
    let svc = '';
    if (req.query.service) { params.push(String(req.query.service).split(',')); svc = `AND service_id = ANY($${params.length})`; }
    const { rows } = await q(
      `SELECT service_id, fingerprint, count(*)::int AS count, max(ts) AS last_seen, min(ts) AS first_seen,
              max(level_num) AS max_level, (array_agg(exc_type ORDER BY ts DESC))[1] AS exc_type,
              (array_agg(left(message, 300) ORDER BY ts DESC))[1] AS message,
              count(DISTINCT environment)::int AS envs
         FROM logs
        WHERE level_num >= 50 AND fingerprint IS NOT NULL AND ts > now() - make_interval(hours => $1) ${svc}
        GROUP BY service_id, fingerprint
        ORDER BY max(ts) DESC LIMIT 200`,
      params,
    );
    return rows;
  });

  app.get('/admin/api/stats', async () => {
    const { rows } = await q(`
      SELECT (SELECT count(*)::int FROM services) AS services,
             (SELECT count(*)::int FROM services WHERE enabled) AS enabled,
             (SELECT count(*)::int FROM logs WHERE ts > now() - interval '24 hours') AS logs_24h,
             (SELECT count(*)::int FROM logs WHERE ts > now() - interval '24 hours' AND level_num >= 50) AS errors_24h`);
    return rows[0];
  });
}
