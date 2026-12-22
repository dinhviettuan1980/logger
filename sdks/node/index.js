'use strict';
// tdv-logger cho Node.js. Dùng không cần sửa code: node --require <đường dẫn>/register.js app.js
// hoặc trong code: require('<đường dẫn>/sdks/node').init()
const crypto = require('node:crypto');
const { loadConfig } = require('./src/config');
const { Client, VERSION } = require('./src/client');
const capture = require('./src/capture');
const { warn } = require('./src/internal');

const STATE_KEY = Symbol.for('tdv-logger.state');
const state = (globalThis[STATE_KEY] ||= { client: null, cfg: null });

function init(overrides) {
  if (state.client || state.disabled) return api;
  try {
    const cfg = loadConfig(overrides);
    state.cfg = cfg;
    if (!cfg.enabled) { state.disabled = true; return api; }
    if (!cfg.url || !cfg.apiKey) {
      state.disabled = true;
      warn(`thiếu ${!cfg.url ? 'LOGGER_URL' : 'LOGGER_API_KEY'} — SDK tắt, app chạy bình thường`, { everyMs: 0 });
      return api;
    }
    state.client = new Client(cfg);
    capture.install(state.client, cfg);
    if (cfg.debug) warn(`đã bật: ${cfg.service} → ${cfg.url} (mode=${cfg.mode}, level=${cfg.level})`, { everyMs: 0, level: 'INFO' });
  } catch (e) {
    state.disabled = true;
    warn(`không khởi động được, SDK tắt: ${e && e.message}`, { everyMs: 0 });
  }
  return api;
}

function log(level, message, attributes) {
  const c = state.client;
  if (!c) return;
  const err = message instanceof Error ? message : attributes instanceof Error ? attributes : null;
  c.capture({
    level,
    message: err && message === err ? `${err.name}: ${err.message}` : String(message),
    logger: 'app',
    exception: err ? { type: err.name, message: err.message, stacktrace: err.stack } : undefined,
    attributes: attributes && !(attributes instanceof Error) ? attributes : undefined,
    ...ctx(),
  });
}

function ctx() {
  const s = capture.context.getStore();
  return s ? { request_id: s.request_id, trace_id: s.trace_id, user: s.user, http: s.http } : {};
}

/** Middleware Express: gắn request_id/HTTP vào mọi log trong request, ghi lỗi 5xx. */
function expressMiddleware() {
  return (req, res, next) => {
    const store = {
      request_id: req.headers['x-request-id'] || crypto.randomUUID(),
      trace_id: (req.headers.traceparent || '').split('-')[1] || undefined,
      http: { method: req.method, path: req.originalUrl || req.url },
    };
    capture.context.run(store, () => {
      res.on('finish', () => {
        store.http = { ...store.http, route: req.route?.path, status: res.statusCode };
      });
      next();
    });
  };
}

/** Plugin Fastify (không bắt buộc — pino của Fastify đã có reqId). */
function fastifyPlugin(fastify, _opts, done) {
  fastify.addHook('onRequest', (req, _reply, next) => {
    capture.context.enterWith({ request_id: req.id, http: { method: req.method, path: req.url } });
    next();
  });
  done();
}
fastifyPlugin[Symbol.for('skip-override')] = true;

async function flush() {
  if (state.client) await state.client.flush();
}

const api = {
  init,
  flush,
  version: VERSION,
  trace: (m, a) => log('trace', m, a),
  debug: (m, a) => log('debug', m, a),
  info: (m, a) => log('info', m, a),
  warn: (m, a) => log('warn', m, a),
  error: (m, a) => log('error', m, a),
  fatal: (m, a) => log('fatal', m, a),
  captureException: (err, attributes) => log('error', err, attributes),
  expressMiddleware,
  fastifyPlugin,
  get enabled() { return !!state.client; },
};

module.exports = api;
