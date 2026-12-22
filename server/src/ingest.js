import zlib from 'node:zlib';
import { q } from './db.js';
import { config } from './config.js';
import { authenticate } from './keys.js';
import { normalizeRecord, ROW_COLUMNS } from './normalize.js';

const COLS = ['service_id', ...ROW_COLUMNS];

async function insertRows(serviceId, rows) {
  if (!rows.length) return 0;
  const values = [];
  const params = [];
  for (const r of rows) {
    const ph = [];
    for (const c of COLS) {
      params.push(c === 'service_id' ? serviceId : c === 'attributes' && r.attributes ? JSON.stringify(r.attributes) : r[c]);
      ph.push(`$${params.length}`);
    }
    values.push(`(${ph.join(',')})`);
  }
  const res = await q(
    `INSERT INTO logs (${COLS.join(',')}) VALUES ${values.join(',')} ON CONFLICT (service_id, id) DO NOTHING RETURNING id`,
    params,
  );
  return res.rowCount;
}

export default async function ingestRoutes(app) {
  // Cho phép body nén gzip (SDK nén mọi lô > 1 KB). bodyLimit tính trên dữ liệu đã giải nén.
  app.addHook('preParsing', async (req, _reply, payload) => {
    if ((req.headers['content-encoding'] || '').toLowerCase() === 'gzip') {
      delete req.headers['content-length'];
      return payload.pipe(zlib.createGunzip());
    }
    return payload;
  });

  app.get('/api/v1/health', async () => ({ ok: true }));

  app.post('/api/v1/logs', { bodyLimit: config.bodyLimitBytes }, async (req, reply) => {
    const auth = await authenticate(req.headers['x-api-key']);
    if (!auth) return reply.code(401).send({ error: 'invalid_key', message: 'Khóa API không hợp lệ hoặc đã bị thu hồi.' });
    if (!auth.enabled) return reply.code(403).send({ error: 'service_disabled', message: `Service ${auth.serviceName} đang tắt.` });

    const body = req.body;
    const records = Array.isArray(body) ? body : body?.records;
    if (!Array.isArray(records) || records.length === 0) {
      return reply.code(400).send({ error: 'invalid_body', message: 'Body phải là { "records": [ … ] } với 1–500 bản ghi.' });
    }
    if (records.length > config.maxRecordsPerBatch) {
      return reply.code(413).send({ error: 'too_many_records', max: config.maxRecordsPerBatch });
    }

    const now = Date.now();
    const rows = [];
    const rejected = [];
    const warnings = new Set();
    const claimed = body?.service;
    if (claimed && claimed !== auth.serviceName) warnings.add('service_mismatch');
    records.forEach((r, index) => {
      const res = normalizeRecord(r, now);
      if (res.error) return rejected.push({ index, reason: res.error });
      for (const w of res.warnings) warnings.add(w);
      if (res.claimedService && res.claimedService !== auth.serviceName) warnings.add('service_mismatch');
      rows.push(res.row);
    });

    const accepted = await insertRows(auth.serviceId, rows);
    const sdk = body?.sdk && typeof body.sdk === 'object' ? body.sdk : null;
    q('UPDATE services SET last_log_at=now(), sdk_info=COALESCE($2, sdk_info) WHERE id=$1', [auth.serviceId, sdk ? JSON.stringify(sdk) : null]).catch(() => {});

    const out = { accepted, duplicates: rows.length - accepted, rejected, warnings: [...warnings] };
    if (warnings.has('service_mismatch')) {
      out.message = `Khóa này thuộc service "${auth.serviceName}", log được ghi cho service đó. Kiểm tra lại LOGGER_SERVICE / LOGGER_API_KEY.`;
    }
    return reply.code(202).send(out);
  });
}
