// Đóng gói SDK thành tdv-logger.tgz (định dạng ustar), không phụ thuộc lệnh tar của hệ thống.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SKIP = new Set(['test', 'tests', '__pycache__', 'node_modules', '.DS_Store']);

function walk(dir, rel, out) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (SKIP.has(d.name) || d.name.endsWith('.pyc')) continue;
    const full = path.join(dir, d.name);
    const r = `${rel}/${d.name}`;
    if (d.isDirectory()) walk(full, r, out);
    else if (d.isFile()) out.push({ name: r, data: fs.readFileSync(full), mtime: fs.statSync(full).mtimeMs });
  }
}

function header(name, size, mtime) {
  const h = Buffer.alloc(512);
  const put = (s, off, len) => h.write(s, off, len, 'utf8');
  const oct = (n, len) => `${n.toString(8).padStart(len - 1, '0')}\0`;
  let prefix = '';
  if (Buffer.byteLength(name) > 100) {
    const i = name.lastIndexOf('/', 154);
    prefix = name.slice(0, i);
    name = name.slice(i + 1);
  }
  put(name, 0, 100);
  put(oct(0o644, 8), 100, 8);
  put(oct(0, 8), 108, 8);
  put(oct(0, 8), 116, 8);
  put(oct(size, 12), 124, 12);
  put(oct(Math.floor(mtime / 1000), 12), 136, 12);
  put('        ', 148, 8);
  put('0', 156, 1);
  put('ustar\0', 257, 6);
  put('00', 263, 2);
  put(prefix, 345, 155);
  let sum = 0;
  for (const b of h) sum += b;
  put(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8);
  return h;
}

let cache = null;

/** tar.gz của sdks/node và sdks/python, nằm dưới thư mục tdv-logger/. Cache theo thời điểm sửa file. */
export function sdkTarball(sdkDir) {
  const files = [];
  for (const lang of ['node', 'python']) {
    const dir = path.join(sdkDir, lang);
    if (fs.existsSync(dir)) walk(dir, `tdv-logger/${lang}`, files);
  }
  const stamp = files.map((f) => `${f.name}:${f.mtime}`).join('|');
  if (cache && cache.stamp === stamp) return cache.buf;
  const parts = [];
  for (const f of files) {
    parts.push(header(f.name, f.data.length, f.mtime), f.data);
    const pad = (512 - (f.data.length % 512)) % 512;
    if (pad) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(1024));
  const buf = zlib.gzipSync(Buffer.concat(parts));
  cache = { stamp, buf };
  return buf;
}
