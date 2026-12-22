import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRecord, normalizeLevel, computeFingerprint } from '../src/normalize.js';

test('levels: tên, bí danh, số kiểu pino', () => {
  assert.equal(normalizeLevel('WARNING'), 'warn');
  assert.equal(normalizeLevel('critical'), 'fatal');
  assert.equal(normalizeLevel(50), 'error');
  assert.equal(normalizeLevel('lạ'), 'info');
});

test('id sai định dạng bị từ chối, thiếu id thì tự sinh kèm cảnh báo', () => {
  assert.equal(normalizeRecord({ id: 'x', message: 'a' }).error, 'invalid_id');
  const r = normalizeRecord({ message: 'a' });
  assert.match(r.row.id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(r.warnings, ['missing_id']);
});

test('thiếu message thì lấy từ exception; không có gì thì từ chối', () => {
  assert.equal(normalizeRecord({ exception: { type: 'E', message: 'm' } }).row.message, 'E: m');
  assert.equal(normalizeRecord({ level: 'info' }).error, 'missing_message');
});

test('ts ở tương lai xa bị kẹp về giờ server', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  const r = normalizeRecord({ message: 'a', ts: '2030-01-01T00:00:00Z' }, now);
  assert.equal(r.row.ts, new Date(now).toISOString());
});

test('trường dài bị cắt chứ không bị từ chối', () => {
  const r = normalizeRecord({ message: 'x'.repeat(20000) });
  assert.ok(r.row.message.length < 9000);
  assert.match(r.row.message, /truncated/);
});

test('fingerprint: cùng lỗi khác số dòng/thư mục → cùng nhóm; khác hàm → khác nhóm', () => {
  const a = computeFingerprint({ exc_type: 'TypeError', stacktrace: 'TypeError: x\n    at f (/a/app.js:10:5)\n    at node:internal/x:1:1' });
  const b = computeFingerprint({ exc_type: 'TypeError', stacktrace: 'TypeError: y\n    at f (/srv/b/app.js:99:1)' });
  const c = computeFingerprint({ exc_type: 'TypeError', stacktrace: 'TypeError: x\n    at g (/a/app.js:10:5)' });
  assert.equal(a, b);
  assert.notEqual(a, c);
  const p1 = computeFingerprint({ exc_type: 'ZeroDivisionError', stacktrace: 'Traceback:\n  File "/x/main.py", line 10, in boom\n' });
  const p2 = computeFingerprint({ exc_type: 'ZeroDivisionError', stacktrace: 'Traceback:\n  File "/y/main.py", line 12, in boom\n' });
  assert.equal(p1, p2);
  assert.equal(computeFingerprint({ message: 'user 12 not found' }), computeFingerprint({ message: 'user 345 not found' }));
});

test('chỉ lỗi (≥ error) mới tự có fingerprint', () => {
  assert.equal(normalizeRecord({ message: 'a', level: 'info' }).row.fingerprint, null);
  assert.ok(normalizeRecord({ message: 'a', level: 'error' }).row.fingerprint);
});
