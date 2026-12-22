import path from 'node:path';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { config, SERVER_DIR } from './config.js';
import { migrate, pool } from './db.js';
import ingestRoutes from './ingest.js';
import adminRoutes from './admin.js';
import registrationRoutes from './registrations.js';
import { scheduleRetention } from './retention.js';

const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'info' }, trustProxy: true, bodyLimit: config.bodyLimitBytes });

app.setErrorHandler((err, req, reply) => {
  const code = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
  if (code >= 500) req.log.error(err);
  reply.code(code).send({ error: code >= 500 ? 'internal_error' : err.code || 'bad_request', message: err.message });
});

await app.register(ingestRoutes);
await app.register(adminRoutes);
await app.register(registrationRoutes);
await app.register(fastifyStatic, { root: path.join(SERVER_DIR, 'public'), prefix: '/' });

const loopback = ['127.0.0.1', 'localhost', '::1'].includes(config.host);
if (!config.adminToken && !loopback) {
  app.log.warn('ADMIN_TOKEN chưa đặt mà server không bind 127.0.0.1: trang admin đang mở cho mọi người!');
}

await migrate(app.log);
scheduleRetention(app.log);
await app.listen({ host: config.host, port: config.port });

const shutdown = async () => {
  await app.close();
  await pool.end();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
