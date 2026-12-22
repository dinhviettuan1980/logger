import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeEnvFile } from '../src/envfile.js';

test('ghi đè dòng LOGGER_* có sẵn, thêm dòng thiếu, giữ nguyên các dòng khác', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lg-')), '.env');
  fs.writeFileSync(f, 'PORT=3000\nLOGGER_API_KEY=old\n# ghi chú\n');
  writeEnvFile(f, { LOGGER_API_KEY: 'new', LOGGER_URL: 'http://x' });
  const text = fs.readFileSync(f, 'utf8');
  assert.match(text, /^PORT=3000$/m);
  assert.match(text, /^LOGGER_API_KEY=new$/m);
  assert.match(text, /^LOGGER_URL=http:\/\/x$/m);
  assert.match(text, /# ghi chú/);
  assert.equal(text.match(/LOGGER_API_KEY/g).length, 1);
});
