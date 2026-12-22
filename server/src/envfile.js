import fs from 'node:fs';

/** Thay hoặc thêm các dòng LOGGER_* trong file .env, giữ nguyên mọi dòng khác. */
export function writeEnvFile(file, vars) {
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split(/\r?\n/) : [];
  const done = new Set();
  const out = lines.map((l) => {
    const m = l.match(/^\s*(?:export\s+)?(LOGGER_[A-Z0-9_]+)\s*=/);
    if (m && m[1] in vars) { done.add(m[1]); return `${m[1]}=${vars[m[1]]}`; }
    return l;
  });
  const missing = Object.keys(vars).filter((k) => !done.has(k));
  if (missing.length) {
    while (out.length && out.at(-1) === '') out.pop();
    out.push('', '# Logger — ghi bởi logger-cli install', ...missing.map((k) => `${k}=${vars[k]}`));
  }
  fs.writeFileSync(file, `${out.join('\n')}\n`, { mode: 0o600 });
}
