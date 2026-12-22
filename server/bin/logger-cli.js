#!/usr/bin/env node
// CLI quản trị Logger.
//   logger-cli list
//   logger-cli scan [thư mục…]            quét repo ở máy này rồi gửi danh sách lên Logger
//   logger-cli enable|disable <service>
//   logger-cli install <service> [--dotenv <đường dẫn .env>]
//        bật service, tạo khóa mới và ghi các dòng LOGGER_* vào .env (không phải chép khóa bằng tay)
// Biến môi trường: LOGGER_ADMIN_URL (mặc định http://127.0.0.1:<PORT>), ADMIN_TOKEN (nếu Logger có đặt).
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../src/config.js';
import { scan } from '../src/scanner.js';
import { writeEnvFile } from '../src/envfile.js';

const base = (process.env.LOGGER_ADMIN_URL || `http://127.0.0.1:${config.port}`).replace(/\/$/, '');
const token = process.env.LOGGER_ADMIN_TOKEN || config.adminToken;

async function api(p, method = 'GET', body) {
  const res = await fetch(`${base}/admin/api/${p}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${data.message || data.error || ''}`);
  return data;
}

function parseEnvBlock(block) {
  return Object.fromEntries(block.split('\n').map((l) => l.match(/^(LOGGER_[A-Z0-9_]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]]));
}

const [cmd, ...args] = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

try {
  switch (cmd) {
    case 'list': {
      for (const s of await api('services')) {
        console.log(`${s.enabled ? '●' : '○'} ${s.id.padEnd(42)} ${`${s.language}/${s.framework}`.padEnd(20)} ${s.keys.length} khóa  ${s.logs_24h} log/24h${s.missing ? '  (không còn thấy)' : ''}`);
      }
      break;
    }
    case 'scan': {
      const roots = args.length ? args.map((a) => path.resolve(a)) : config.scanRoots;
      const services = scan({ roots, owner: config.githubOwner });
      const r = await api('discovery', 'POST', { roots, services });
      console.log(`Tìm thấy ${r.found} service, thêm mới ${r.added}, không còn thấy: ${r.missing.join(', ') || 'không'}`);
      break;
    }
    case 'enable':
    case 'disable': {
      const id = args[0];
      if (!id) throw new Error(`cần tên service: logger-cli ${cmd} <service>`);
      const r = await api(`services/${encodeURIComponent(id)}`, 'PATCH', { enabled: cmd === 'enable' });
      console.log(`${id}: ${r.enabled ? 'đã bật' : 'đã tắt'}`);
      if (r.newKey) console.log(`Khóa mới (chỉ hiện một lần): ${r.newKey.key}`);
      break;
    }
    case 'install': {
      const id = args[0];
      if (!id) throw new Error('cần tên service: logger-cli install <service> [--dotenv .env]');
      const svc = (await api('services')).find((s) => s.id === id);
      if (!svc) throw new Error(`không có service ${id} (chạy "logger-cli scan" trước?)`);
      const envFile = path.resolve(flag('--dotenv') || path.join(svc.path || '.', '.env'));
      const current = fs.existsSync(envFile) ? fs.readFileSync(envFile, 'utf8') : '';
      // Khóa cũ đang nằm trong chính file này (nếu còn active) sẽ được thu hồi sau khi ghi khóa mới = xoay vòng.
      const oldRaw = (current.match(/^\s*LOGGER_API_KEY\s*=\s*["']?(lgk_[A-Za-z0-9]+)/m) || [])[1];
      const oldKey = oldRaw && svc.keys.find((k) => k.prefix === oldRaw.slice(0, 12));
      if (oldKey && svc.keys.length >= 2) await api(`keys/${oldKey.id}`, 'DELETE'); // đủ 2 khóa: phải thu hồi trước
      const r = svc.enabled ? null : await api(`services/${encodeURIComponent(id)}`, 'PATCH', { enabled: true });
      const issued = r?.newKey ? r : await api(`services/${encodeURIComponent(id)}/keys`, 'POST');
      const vars = parseEnvBlock(issued.snippet.env);
      for (const k of ['LOGGER_ENV', 'LOGGER_MODE', 'LOGGER_LEVEL']) if (new RegExp(`^${k}=`, 'm').test(current)) delete vars[k]; // giữ giá trị đã chỉnh
      writeEnvFile(envFile, vars);
      if (oldKey && svc.keys.length < 2) await api(`keys/${oldKey.id}`, 'DELETE');
      console.log(`Đã bật ${id} và ghi ${Object.keys(vars).join(', ')} vào ${envFile}`);
      if (oldKey) console.log(`Đã thu hồi khóa cũ ${oldKey.prefix}… (đang nằm trong file này).`);
      console.log(`Khóa ${issued.newKey.prefix}… — Logger chỉ giữ hash. Khởi động lại service để áp dụng.`);
      console.log(`\n${issued.snippet.activation.title}:\n${issued.snippet.activation.lines.join('\n')}`);
      break;
    }
    default:
      console.log('Dùng: logger-cli list | scan [thư mục…] | enable <service> | disable <service> | install <service> [--dotenv .env]');
      process.exitCode = cmd ? 1 : 0;
  }
} catch (e) {
  console.error(`Lỗi: ${e.message}`);
  process.exitCode = 1;
}
