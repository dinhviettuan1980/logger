'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { fromJsonLine } = require('../src/capture');

const REGISTER = path.join(__dirname, '..', 'register.js');

function mockLogger(status = 202) {
  const got = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body = Buffer.concat(chunks);
      if (req.headers['content-encoding'] === 'gzip') body = zlib.gunzipSync(body);
      got.push({ key: req.headers['x-api-key'], body: JSON.parse(body) });
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(status === 202 ? { accepted: 1, warnings: [] } : { error: 'x' }));
    });
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, got, url: `http://127.0.0.1:${server.address().port}` })));
}

function runApp(code, env) {
  return new Promise((ok) => {
    const { spawn } = require('node:child_process');
    const p = spawn(process.execPath, ['-r', REGISTER, '-e', code], { env: { ...process.env, ...env }, cwd: os.tmpdir() });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (status) => ok({ status, out, err }));
  });
}

test('pino JSON → bản ghi có cấu trúc', () => {
  const r = fromJsonLine({ level: 50, time: 0, msg: 'boom', reqId: 'r1', req: { method: 'GET', url: '/x' }, err: { type: 'TypeError', message: 'm', stack: 's' }, extra: 1 });
  assert.equal(r.level, 'error');
  assert.equal(r.request_id, 'r1');
  assert.deepEqual(r.http, { method: 'GET', path: '/x' });
  assert.equal(r.exception.type, 'TypeError');
  assert.deepEqual(r.attributes, { extra: 1 });
});

test('tee: console vẫn in ra và log được gửi về kèm khóa', async () => {
  const m = await mockLogger();
  const r = await runApp("console.log('hello', 1); console.error(new Error('bad')); setTimeout(()=>{}, 1200)",
    { LOGGER_URL: m.url, LOGGER_API_KEY: 'lgk_test', LOGGER_SERVICE: 's', LOGGER_FLUSH_MS: '200' });
  m.server.close();
  assert.match(r.out, /hello 1/);
  const recs = m.got.flatMap((g) => g.body.records);
  assert.equal(m.got[0].key, 'lgk_test');
  assert.ok(recs.find((x) => x.message === 'hello 1' && x.level === 'info'));
  assert.ok(recs.find((x) => x.level === 'error' && x.exception.type === 'Error'));
});

test('exclusive: không in ra console', async () => {
  const m = await mockLogger();
  const r = await runApp("console.log('secret-line'); setTimeout(()=>{}, 800)",
    { LOGGER_URL: m.url, LOGGER_API_KEY: 'lgk_test', LOGGER_MODE: 'exclusive', LOGGER_FLUSH_MS: '200' });
  m.server.close();
  assert.doesNotMatch(r.out, /secret-line/);
  assert.ok(m.got.flatMap((g) => g.body.records).find((x) => x.message === 'secret-line'));
});

test('thiếu khóa: một cảnh báo, app chạy bình thường', async () => {
  const r = await runApp("console.log('ok')", { LOGGER_URL: 'http://127.0.0.1:1', LOGGER_API_KEY: '' });
  assert.equal(r.status, 0);
  assert.match(r.out, /ok/);
  assert.match(r.err, /thiếu LOGGER_API_KEY/);
});

test('Logger không trả lời: ghi spool, lần chạy sau gửi bù', async () => {
  const spool = fs.mkdtempSync(path.join(os.tmpdir(), 'lg-spool-'));
  await runApp("console.warn('lost?'); setTimeout(()=>{}, 300)", { LOGGER_URL: 'http://127.0.0.1:1', LOGGER_API_KEY: 'lgk_t', LOGGER_SPOOL_DIR: spool, LOGGER_FLUSH_MS: '60000' });
  assert.equal(fs.readdirSync(spool).length, 1); // thoát khi chưa gửi → ghi spool đồng bộ
  const m = await mockLogger();
  await runApp('setTimeout(()=>{}, 2500)', { LOGGER_URL: m.url, LOGGER_API_KEY: 'lgk_t', LOGGER_SPOOL_DIR: spool });
  m.server.close();
  assert.ok(m.got.flatMap((g) => g.body.records).find((x) => x.message === 'lost?'));
  assert.equal(fs.readdirSync(spool).length, 0);
});
