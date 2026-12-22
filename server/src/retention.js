import { q } from './db.js';
import { config } from './config.js';
import { purgeStaleReveals } from './registrations.js';

const BATCH = 5000;

async function deleteOlder(maxLevelNum, days) {
  let total = 0;
  for (;;) {
    const r = await q(
      `DELETE FROM logs WHERE ctid IN (
         SELECT ctid FROM logs WHERE level_num <= $1 AND ts < now() - make_interval(days => $2) LIMIT ${BATCH})`,
      [maxLevelNum, days],
    );
    total += r.rowCount;
    if (r.rowCount < BATCH) return total;
  }
}

/** Dọn log theo thời hạn giữ của từng mức. Xóa theo lô nhỏ để không khóa bảng lâu. */
export async function runRetention(log = console) {
  const { debugDays, infoDays, allDays } = config.retention;
  const removed = {
    debug: await deleteOlder(20, debugDays),
    info: await deleteOlder(30, infoDays),
    all: await deleteOlder(100, allDays),
  };
  await purgeStaleReveals();
  const n = removed.debug + removed.info + removed.all;
  if (n) log.info({ removed }, `retention: đã xóa ${n} bản ghi`);
  return removed;
}

export function scheduleRetention(log) {
  const tick = () => runRetention(log).catch((e) => log.error(e, 'retention failed'));
  setTimeout(tick, 30_000).unref();
  setInterval(tick, 60 * 60 * 1000).unref();
}
