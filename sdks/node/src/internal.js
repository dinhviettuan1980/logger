'use strict';
// Ghi cảnh báo của chính SDK ra stderr gốc (không qua phần bắt log, tránh vòng lặp). Có giới hạn tần suất.
const fs = require('node:fs');

const last = new Map();
let rawStderrWrite = null;

function setRawStderr(fn) { rawStderrWrite = fn; }

function warn(msg, { key = msg, everyMs = 60_000, level = 'WARN' } = {}) {
  const now = Date.now();
  if (now - (last.get(key) || 0) < everyMs) return;
  last.set(key, now);
  const line = `[tdv-logger] ${level} ${msg}\n`;
  try {
    if (rawStderrWrite) rawStderrWrite(line);
    else fs.writeSync(2, line);
  } catch { /* không bao giờ ném lỗi */ }
}

module.exports = { warn, setRawStderr };
