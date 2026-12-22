import path from 'node:path';
import { config, REPO_DIR } from './config.js';

/**
 * Đoạn cấu hình cho một service. `key` là khóa thô nếu vừa tạo (chỉ hiện một lần),
 * nếu không thì để chỗ trống.
 */
export function buildSnippet(service, key) {
  const envBlock = [
    `LOGGER_URL=${config.publicUrl}`,
    `LOGGER_API_KEY=${key || '<bấm "Tạo khóa" để lấy khóa — khóa chỉ hiện một lần>'}`,
    `LOGGER_SERVICE=${service.name}`,
    'LOGGER_ENV=production',
    'LOGGER_MODE=tee',
    'LOGGER_LEVEL=info',
  ].join('\n');

  const nodeRegister = path.join(config.sdkDir, 'node', 'register.js');
  const pyAutoload = path.join(config.sdkDir, 'python', 'autoload');
  const pySdk = path.join(config.sdkDir, 'python');
  const cli = path.join(REPO_DIR, 'server', 'bin', 'logger-cli.js');
  const envFile = service.path ? path.join(service.path, '.env') : '<thư mục service>/.env';

  const activation = {
    node: {
      title: 'Bật không sửa code (Node): nạp SDK trước khi app chạy',
      lines: [
        `# Cách 1 — biến môi trường (pm2 ecosystem / systemd / shell):`,
        `NODE_OPTIONS="--require ${nodeRegister}"`,
        ``,
        `# Cách 2 — một dòng đầu tiên trong file khởi động (main.ts / server.js):`,
        `require('${nodeRegister}');`,
      ],
      note: 'SDK bắt mọi thứ ghi ra stdout/stderr: console.*, pino (Fastify), Nest Logger, morgan… Ở chế độ tee, output cũ vẫn giữ nguyên.',
    },
    python: {
      title: 'Bật không sửa code (Python): sitecustomize nạp SDK khi interpreter khởi động',
      lines: [
        `PYTHONPATH="${pyAutoload}:${pySdk}"`,
        ``,
        `# hoặc một dòng đầu tiên trong main.py:`,
        `import sys; sys.path.insert(0, "${pySdk}"); import tdv_logger; tdv_logger.install()`,
        ``,
        `# hoặc bền qua mọi lần deploy/pm2 --update-env: file .pth trong site-packages của venv`,
        `# (<venv>/lib/python3.X/site-packages/zz_tdv_logger.pth), khóa để trong file riêng ngoài repo:`,
        `${pySdk}`,
        `import os; os.environ.setdefault('LOGGER_ENV_FILE', '<đường dẫn file chứa LOGGER_*>'); import tdv_logger; tdv_logger.install()`,
      ],
      note: 'SDK móc vào module logging chuẩn: mọi logger.debug/info/… (kể cả uvicorn) đều được gửi về. Không cần cài thêm gói nào.',
    },
  }[service.language] || {
    title: `Chưa có SDK cho ${service.language}`,
    lines: ['# SDK Java/Go chưa làm. Tạm thời có thể gửi trực tiếp qua HTTP theo CONTRACT.md.'],
    note: '',
  };

  return {
    env: envBlock,
    envFile,
    activation,
    cli: `node ${cli} install ${service.id} --dotenv ${envFile}`,
    cliNote: 'Lệnh này tạo khóa mới và ghi thẳng các dòng LOGGER_* vào file .env của service — không phải chép khóa bằng tay.',
  };
}
