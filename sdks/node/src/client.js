'use strict';
// Gửi log bất đồng bộ theo lô, thử lại có giãn cách, ghi spool khi Logger không trả lời.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { warn } = require('./internal');

const VERSION = require('../package.json').version;
const LEVELS = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60 };
const RETRY_DELAYS = [1000, 2000, 4000];
const SENSITIVE = /pass(word)?|passwd|secret|token|authorization|cookie|api[-_]?key|credential/i;

function redact(v, depth = 0) {
  if (!v || typeof v !== 'object' || depth > 5) return v;
  if (Array.isArray(v)) return v.map((x) => redact(x, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = SENSITIVE.test(k) ? '[redacted]' : redact(x, depth + 1);
  return out;
}

class Client {
  constructor(cfg) {
    this.cfg = cfg;
    this.minLevel = LEVELS[cfg.level] || LEVELS.info;
    this.queue = [];
    this.dropped = 0;
    this.sending = false;
    this.state = 'ok'; // ok | retrying | disabled | invalid_key
    this.pausedUntil = 0;
    this.seq = 0;
    this.host = os.hostname();
    this.sdk = { name: 'tdv-logger-node', version: VERSION, language: 'node', runtime: process.version, host: this.host, pid: process.pid };
    this.timer = setInterval(() => this.flush(), cfg.flushMs);
    this.timer.unref();
    // Thoát tiến trình: không gửi kịp nữa → ghi phần còn lại xuống spool, lần chạy sau sẽ gửi.
    process.on('exit', () => this.spoolSync(this.queue.splice(0)));
    setTimeout(() => this.drainSpool(), 1500).unref();
  }

  /** Có nên nhận bản ghi ở mức này không (dùng để quyết định nuốt output ở chế độ exclusive). */
  accepts(level) {
    return (LEVELS[level] || 30) >= this.minLevel && this.state !== 'disabled' && this.state !== 'invalid_key';
  }

  capture(rec) {
    try {
      if (!this.accepts(rec.level)) return false;
      const r = {
        id: crypto.randomUUID(),
        ts: rec.ts || new Date().toISOString(),
        service: this.cfg.service || undefined,
        environment: this.cfg.environment,
        host: this.host,
        ...rec,
      };
      if (r.attributes) r.attributes = redact(r.attributes);
      if (this.queue.length >= this.cfg.queueMax) {
        // Đầy: bỏ bản ghi mức thấp cũ nhất trước, lỗi giữ lại sau cùng.
        const i = this.queue.findIndex((x) => (LEVELS[x.level] || 30) < LEVELS.warn);
        this.queue.splice(i >= 0 ? i : 0, 1);
        this.dropped++;
      }
      this.queue.push(r);
      if (this.queue.length >= this.cfg.batchSize) setImmediate(() => this.flush());
      return true;
    } catch {
      return false;
    }
  }

  async flush() {
    if (this.sending || !this.queue.length || Date.now() < this.pausedUntil) return;
    this.sending = true;
    try {
      while (this.queue.length && Date.now() >= this.pausedUntil) {
        const batch = this.queue.splice(0, this.cfg.batchSize);
        await this.deliver(batch);
      }
    } catch (e) {
      warn(`lỗi nội bộ khi gửi: ${e && e.message}`);
    } finally {
      this.sending = false;
    }
  }

  async post(records) {
    const sdk = this.dropped ? { ...this.sdk, dropped: this.dropped } : this.sdk;
    let body = Buffer.from(JSON.stringify({ service: this.cfg.service || undefined, sdk, records }));
    const headers = { 'content-type': 'application/json', 'x-api-key': this.cfg.apiKey };
    if (body.length > 1024) {
      body = zlib.gzipSync(body);
      headers['content-encoding'] = 'gzip';
    }
    const res = await fetch(`${this.cfg.url}/api/v1/logs`, { method: 'POST', headers, body, signal: AbortSignal.timeout(this.cfg.timeoutMs) });
    let json = null;
    try { json = await res.json(); } catch { /* bỏ qua */ }
    return { status: res.status, json };
  }

  /** Gửi một lô. Trả true nếu xong (gửi được hoặc đã xử lý dứt điểm), false nếu đã ghi spool. */
  async deliver(batch, attempt = 0) {
    let r;
    try {
      r = await this.post(batch);
    } catch (e) {
      r = { status: 0, error: e };
    }
    const s = r.status;
    if (s === 202 || s === 200) {
      this.dropped = 0;
      if (this.state !== 'ok') warn(`đã kết nối lại Logger (${this.cfg.url})`, { key: 'reconnect', everyMs: 0, level: 'INFO' });
      this.state = 'ok';
      if (r.json?.warnings?.includes('service_mismatch')) warn(r.json.message || 'service_mismatch', { key: 'mismatch', everyMs: 600_000 });
      if (r.json?.rejected?.length) warn(`Logger từ chối ${r.json.rejected.length} bản ghi: ${r.json.rejected[0].reason}`, { key: 'rejected' });
      if (this.hasSpool) setImmediate(() => this.drainSpool());
      return true;
    }
    if (s === 403) {
      this.state = 'disabled';
      this.pausedUntil = Date.now() + 60_000;
      warn(`service đang TẮT trên Logger — bỏ log, kiểm tra lại sau 60 giây`, { key: 'disabled', everyMs: 600_000, level: 'INFO' });
      const dropped = batch.concat(this.queue.splice(0));
      if (this.cfg.mode === 'exclusive' && this.onFallback) this.onFallback(dropped); // exclusive: in trả lại, không để mất
      setTimeout(() => { if (this.state === 'disabled') this.state = 'ok'; }, 60_000).unref();
      return true;
    }
    if (s === 401) {
      this.state = 'invalid_key';
      this.pausedUntil = Date.now() + 300_000;
      warn(`LOGGER_API_KEY không hợp lệ hoặc đã bị thu hồi (${String(this.cfg.apiKey).slice(0, 12)}…). Log được giữ trong spool; sửa khóa rồi khởi động lại.`,
        { key: 'invalid_key', everyMs: 600_000, level: 'ERROR' });
      this.spoolSync(batch.concat(this.queue.splice(0)));
      setTimeout(() => { if (this.state === 'invalid_key') this.state = 'ok'; }, 300_000).unref();
      return false;
    }
    if (s === 413 && batch.length > 1) {
      const mid = Math.ceil(batch.length / 2);
      await this.deliver(batch.slice(0, mid));
      await this.deliver(batch.slice(mid));
      return true;
    }
    if (s === 400 || s === 413) {
      warn(`Logger trả ${s} (${r.json?.error || ''}) — bỏ ${batch.length} bản ghi`, { key: `http${s}` });
      return true;
    }
    // 429, 5xx, lỗi mạng, timeout → thử lại có giãn cách rồi ghi spool.
    if (attempt < RETRY_DELAYS.length) {
      this.state = 'retrying';
      const retryAfter = Number(r.json?.retry_after) * 1000;
      const delay = (retryAfter > 0 ? retryAfter : RETRY_DELAYS[attempt]) * (0.8 + Math.random() * 0.4);
      await new Promise((ok) => setTimeout(ok, delay).unref());
      return this.deliver(batch, attempt + 1);
    }
    warn(`không gửi được tới ${this.cfg.url} (${s || r.error?.cause?.code || r.error?.name || 'lỗi mạng'}) — ghi spool`, { key: 'spool' });
    this.spoolSync(batch);
    this.pausedUntil = Date.now() + 10_000;
    return false;
  }

  // ---------------- spool ----------------
  spoolSync(records) {
    if (!records || !records.length) return;
    try {
      fs.mkdirSync(this.cfg.spoolDir, { recursive: true });
      const file = path.join(this.cfg.spoolDir, `spool-${process.pid}-${Date.now()}-${this.seq++}.ndjson`);
      fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
      this.hasSpool = true;
      this.trimSpool();
    } catch (e) {
      warn(`không ghi được spool ${this.cfg.spoolDir}: ${e.message}`, { key: 'spoolerr' });
    }
  }

  spoolFiles() {
    try {
      // File đang được một tiến trình đã chết gửi dở (quá 10 phút): trả lại hàng đợi spool.
      for (const f of fs.readdirSync(this.cfg.spoolDir)) {
        const m = f.match(/^(.*\.ndjson)\.sending-\d+$/);
        if (!m) continue;
        const full = path.join(this.cfg.spoolDir, f);
        try { if (Date.now() - fs.statSync(full).mtimeMs > 600_000) fs.renameSync(full, path.join(this.cfg.spoolDir, m[1])); } catch { /* bỏ qua */ }
      }
      return fs.readdirSync(this.cfg.spoolDir)
        .filter((f) => f.endsWith('.ndjson'))
        .map((f) => path.join(this.cfg.spoolDir, f))
        .map((f) => ({ f, st: fs.statSync(f) }))
        .sort((a, b) => a.st.mtimeMs - b.st.mtimeMs);
    } catch { return []; }
  }

  trimSpool() {
    const files = this.spoolFiles();
    let total = files.reduce((n, x) => n + x.st.size, 0);
    for (const x of files) {
      if (total <= this.cfg.spoolMaxBytes) break;
      try { fs.unlinkSync(x.f); total -= x.st.size; warn('spool đầy — đã xóa file cũ nhất', { key: 'spoolfull' }); } catch { /* bỏ qua */ }
    }
  }

  async drainSpool() {
    if (this.draining || Date.now() < this.pausedUntil) return;
    this.draining = true;
    try {
      const files = this.spoolFiles();
      this.hasSpool = files.length > 0;
      for (const { f } of files) {
        const claimed = `${f}.sending-${process.pid}`;
        try { fs.renameSync(f, claimed); } catch { continue; } // tiến trình khác đã nhận file này
        const records = fs.readFileSync(claimed, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
        let ok = true;
        for (let i = 0; i < records.length && ok; i += this.cfg.batchSize) {
          const r = await this.post(records.slice(i, i + this.cfg.batchSize)).catch(() => ({ status: 0 }));
          ok = r.status === 202 || r.status === 400 || r.status === 403; // 403: service tắt → bỏ luôn
        }
        if (ok) fs.unlinkSync(claimed);
        else { fs.renameSync(claimed, f); break; }
      }
      this.hasSpool = this.spoolFiles().length > 0;
    } catch (e) {
      warn(`lỗi khi gửi lại spool: ${e.message}`, { key: 'drain' });
    } finally {
      this.draining = false;
    }
  }
}

module.exports = { Client, LEVELS, VERSION };
