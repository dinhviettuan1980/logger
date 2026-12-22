'use strict';
// Bắt log mà không cần sửa code: bọc console.*, process.stdout/stderr.write và fs.write(Sync) trên fd 1/2
// (pino ghi thẳng vào fd 1 qua sonic-boom). Chế độ tee: luôn gọi hàm gốc. exclusive: nuốt phần đã gửi được.
const fs = require('node:fs');
const util = require('node:util');
const { AsyncLocalStorage } = require('node:async_hooks');
const { setRawStderr } = require('./internal');

const context = new AsyncLocalStorage();
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const NEST = /^\[Nest\]\s+\d+\s+-\s+(.+?)\s+(LOG|ERROR|WARN|DEBUG|VERBOSE|FATAL)\s+\[([^\]]+)\]\s?(.*)$/;
const NEST_LEVEL = { LOG: 'info', ERROR: 'error', WARN: 'warn', DEBUG: 'debug', VERBOSE: 'trace', FATAL: 'fatal' };
const PINO_LEVEL = { 10: 'trace', 20: 'debug', 30: 'info', 40: 'warn', 50: 'error', 60: 'fatal' };
const CONTINUATION = /^\s+at\s|^\s{4,}\S|^\s*\.\.\. \d+ more|^Caused by:|^\s*\^+\s*$|^\s*\}\s*$/;
const EXC_HEAD = /^([A-Z][\w.$]*(?:Error|Exception))(?:\s\[[^\]]*\])?:\s?(.*)$/;
const PINO_KNOWN = new Set(['level', 'time', 'msg', 'message', 'pid', 'hostname', 'v', 'reqId', 'req', 'res', 'err', 'error', 'responseTime', 'name', 'context']);

function exceptionFromError(e) {
  if (!e || typeof e !== 'object') return undefined;
  return { type: e.name || e.constructor?.name || 'Error', message: String(e.message ?? ''), stacktrace: typeof e.stack === 'string' ? e.stack : undefined };
}

function withContext(rec) {
  const ctx = context.getStore();
  if (!ctx) return rec;
  return {
    request_id: ctx.request_id,
    trace_id: ctx.trace_id,
    user: ctx.user,
    ...rec,
    http: rec.http || ctx.http,
  };
}

/** Một dòng JSON (pino, winston json, bunyan…) → bản ghi. */
function fromJsonLine(o) {
  let level = typeof o.level === 'number' ? PINO_LEVEL[Math.round(o.level / 10) * 10] || 'info' : String(o.level || o.severity || 'info').toLowerCase();
  if (level === 'warning') level = 'warn';
  const err = o.err || o.error;
  const rec = {
    level,
    message: String(o.msg ?? o.message ?? (err && err.message) ?? ''),
    logger: o.name || o.context || undefined,
    ts: typeof o.time === 'number' ? new Date(o.time).toISOString() : o.timestamp || o.time || undefined,
    request_id: o.reqId || o.requestId || o.req?.id || undefined,
  };
  if (o.req && (o.req.method || o.req.url)) rec.http = { method: o.req.method, path: o.req.url };
  if (o.res?.statusCode) rec.http = { ...rec.http, status: o.res.statusCode };
  if (err && typeof err === 'object') rec.exception = { type: err.type || err.name, message: err.message, stacktrace: err.stack };
  const attrs = {};
  for (const [k, v] of Object.entries(o)) if (!PINO_KNOWN.has(k)) attrs[k] = v;
  if (o.responseTime !== undefined) attrs.responseTime = o.responseTime;
  if (Object.keys(attrs).length) rec.attributes = attrs;
  return rec;
}

function guessLevel(line, stream) {
  const head = line.slice(0, 60);
  const m = head.match(/\b(FATAL|CRITICAL|ERROR|ERR|WARN(?:ING)?|INFO|DEBUG|TRACE)\b/i);
  if (m) {
    const w = m[1].toUpperCase();
    if (w === 'FATAL' || w === 'CRITICAL') return 'fatal';
    if (w.startsWith('ERR')) return 'error';
    if (w.startsWith('WARN')) return 'warn';
    return w.toLowerCase();
  }
  return stream === 'stderr' ? 'warn' : 'info';
}

function install(client, cfg) {
  const exclusive = cfg.mode === 'exclusive';
  let inConsole = false; // đang trong console.* (đã tự tạo bản ghi) → bỏ qua lần ghi stdout tương ứng
  let inWrite = false; // đang trong process.stdout.write (tránh bắt trùng qua fs.writeSync bên dưới)
  const buffers = { stdout: '', stderr: '' };
  const pending = { stdout: null, stderr: null };
  const timers = { stdout: null, stderr: null };

  const emit = (stream) => {
    const p = pending[stream];
    pending[stream] = null;
    if (!p) return;
    if (p.extra.length) {
      const stack = [p.rec.exception?.stacktrace, ...p.extra].filter(Boolean).join('\n');
      const head = p.extra.map((l) => l.match(EXC_HEAD)).find(Boolean);
      p.rec.exception = { type: p.rec.exception?.type || head?.[1], message: p.rec.exception?.message || head?.[2], stacktrace: stack };
    }
    client.capture(p.rec);
  };

  /** Xử lý một dòng hoàn chỉnh. Trả true nếu dòng đã được nhận (để exclusive biết có nuốt được không). */
  const handleLine = (stream, raw) => {
    const line = raw.replace(ANSI, '').replace(/\r$/, '');
    if (!line.trim()) return true;
    const p = pending[stream];
    if (p && (CONTINUATION.test(line) || ((LEVEL_NUM[p.rec.level] || 0) >= 50 && EXC_HEAD.test(line)))) {
      if (p.extra.length < 200) p.extra.push(line);
      return p.accepted;
    }
    emit(stream);
    let rec;
    if (line.startsWith('{')) {
      try { rec = fromJsonLine(JSON.parse(line)); } catch { rec = null; }
    }
    if (!rec) {
      const n = line.match(NEST);
      if (n) rec = { level: NEST_LEVEL[n[2]], logger: n[3], message: n[4] };
    }
    if (!rec) {
      const exc = line.match(EXC_HEAD);
      rec = { level: exc ? 'error' : guessLevel(line, stream), message: line, logger: stream };
      if (exc) rec.exception = { type: exc[1], message: exc[2] };
    }
    rec = withContext(rec);
    const accepted = client.accepts(rec.level);
    pending[stream] = { rec, extra: [], accepted };
    clearTimeout(timers[stream]);
    timers[stream] = setTimeout(() => emit(stream), 100);
    timers[stream].unref();
    return accepted;
  };

  /** Nhận một đoạn output. Trả true nếu cả đoạn đã được gửi đi (exclusive mới được nuốt). */
  const handleChunk = (stream, chunk, encoding) => {
    try {
      const text = typeof chunk === 'string' ? chunk : Buffer.isBuffer(chunk) || chunk instanceof Uint8Array ? Buffer.from(chunk).toString(typeof encoding === 'string' ? encoding : 'utf8') : String(chunk);
      const all = buffers[stream] + text;
      const lines = all.split('\n');
      buffers[stream] = lines.pop();
      if (buffers[stream].length > 64 * 1024) { lines.push(buffers[stream]); buffers[stream] = ''; }
      let accepted = true;
      for (const l of lines) accepted = handleLine(stream, l) && accepted;
      return accepted && !buffers[stream];
    } catch {
      return false;
    }
  };

  // ---- process.stdout / process.stderr ----
  const raw = {};
  for (const stream of ['stdout', 'stderr']) {
    const s = process[stream];
    const orig = s.write.bind(s);
    raw[stream] = orig;
    s.write = function (chunk, encoding, cb) {
      if (inConsole || inWrite) return orig(chunk, encoding, cb);
      const sent = cfg.captureStdout ? handleChunk(stream, chunk, encoding) : false;
      if (exclusive && sent) {
        const done = typeof encoding === 'function' ? encoding : cb;
        if (typeof done === 'function') process.nextTick(done);
        return true;
      }
      inWrite = true;
      try { return orig(chunk, encoding, cb); } finally { inWrite = false; }
    };
  }
  // exclusive: bản ghi đã nuốt nhưng Logger từ chối (service tắt) → in ra như bình thường.
  client.onFallback = (records) => {
    inConsole = true;
    try {
      for (const r of records) {
        const text = [r.message, r.exception?.stacktrace].filter(Boolean).join('\n');
        ((LEVEL_NUM[r.level] || 30) >= 40 ? raw.stderr : raw.stdout)(`${text}\n`);
      }
    } catch { /* bỏ qua */ } finally { inConsole = false; }
  };
  setRawStderr((line) => { inConsole = true; try { raw.stderr(line); } finally { inConsole = false; } });

  // ---- fs.writeSync / fs.write trên fd 1, 2 (pino/sonic-boom) ----
  if (cfg.captureStdout) {
    const origWriteSync = fs.writeSync;
    fs.writeSync = function (fd, buffer, ...rest) {
      if ((fd === 1 || fd === 2) && !inConsole && !inWrite) {
        const sent = handleChunk(fd === 1 ? 'stdout' : 'stderr', buffer, typeof rest[0] === 'string' ? rest[0] : rest[1]);
        if (exclusive && sent) return typeof buffer === 'string' ? Buffer.byteLength(buffer) : buffer.length;
      }
      return origWriteSync.call(fs, fd, buffer, ...rest);
    };
    const origWrite = fs.write;
    fs.write = function (fd, buffer, ...rest) {
      if ((fd === 1 || fd === 2) && !inConsole && !inWrite) {
        const sent = handleChunk(fd === 1 ? 'stdout' : 'stderr', buffer, typeof rest[0] === 'string' ? rest[0] : rest[1]);
        if (exclusive && sent) {
          const cb = rest.find((x) => typeof x === 'function');
          const n = typeof buffer === 'string' ? Buffer.byteLength(buffer) : buffer.length;
          if (cb) process.nextTick(cb, null, n, buffer);
          return;
        }
      }
      return origWrite.call(fs, fd, buffer, ...rest);
    };
  }

  // ---- console.* : tự tạo bản ghi có cấu trúc (lấy được Error thật) ----
  if (cfg.captureConsole) {
    const map = { log: 'info', info: 'info', debug: 'debug', trace: 'trace', warn: 'warn', error: 'error' };
    for (const [method, level] of Object.entries(map)) {
      const orig = console[method];
      if (typeof orig !== 'function') continue;
      console[method] = function (...args) {
        let sent = false;
        if (!inConsole) {
          try {
            const err = args.find((a) => a instanceof Error);
            const rest = err ? args.filter((a) => a !== err) : args;
            const message = rest.length ? util.format(...rest) : err ? `${err.name}: ${err.message}` : '';
            // Cảnh báo của chính Node ("(node:123) DeprecationWarning: …") đi qua console.error nhưng chỉ là warn.
            const lvl = /^\(node:\d+\) \w*Warning:/.test(message) ? 'warn' : err && level === 'info' ? 'error' : level;
            sent = client.capture(withContext({ level: lvl, message, logger: 'console', exception: exceptionFromError(err) }));
          } catch { /* bỏ qua */ }
        }
        if (exclusive && sent) return undefined;
        inConsole = true;
        try { return orig.apply(this, args); } finally { inConsole = false; }
      };
    }
  }

  // ---- Lỗi làm sập tiến trình: ghi lại, KHÔNG thay đổi hành vi thoát ----
  if (cfg.captureUncaught) {
    process.on('uncaughtExceptionMonitor', (err, origin) => {
      try {
        client.capture({ level: 'fatal', message: `${origin}: ${err && err.message}`, logger: 'process', exception: exceptionFromError(err) });
        client.spoolSync(client.queue.splice(0));
      } catch { /* bỏ qua */ }
    });
  }

  return { context };
}

const LEVEL_NUM = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60 };

module.exports = { install, context, fromJsonLine };
