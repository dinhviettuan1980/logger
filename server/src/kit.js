// Gói tích hợp cho một service đã duyệt: các bước cụ thể theo ngôn ngữ/framework bên kia đã khai trong form.
import { config } from './config.js';

const FRAMEWORK_NOTES = {
  express: 'Express: không cần sửa code. Muốn mọi log trong một request có request_id thì thêm app.use(require("./tdv-logger/node").expressMiddleware()) trước các route.',
  fastify: 'Fastify: pino có sẵn đã được bắt, kèm reqId của từng request. Không cần sửa code.',
  nestjs: 'NestJS: Nest Logger và lỗi trong ExceptionsHandler đã được bắt. Không cần sửa code.',
  fastapi: 'FastAPI/uvicorn: log của uvicorn và mọi logging.getLogger(...) đã được bắt. Muốn có request_id thì thêm: from tdv_logger.asgi import LoggerMiddleware; app.add_middleware(LoggerMiddleware).',
  flask: 'Flask: mọi app.logger và logging.getLogger(...) đã được bắt, kể cả lỗi 500.',
  django: 'Django: mọi logging.getLogger(...) đã được bắt, kể cả django.request (lỗi 500).',
};

export function buildKit(service, rawKey, revealedAt = null) {
  const r = service.request || {};
  const lang = r.language || service.language;
  const base = config.publicUrl;
  const env = [
    `LOGGER_URL=${base}`,
    `LOGGER_API_KEY=${rawKey || (revealedAt ? '<khóa bạn đã lấy trước đó>' : '<khóa: bấm "Hiện khóa" ở trên — chỉ hiện một lần>')}`,
    `LOGGER_SERVICE=${service.name}`,
    `LOGGER_ENV=${r.environment || 'production'}`,
    `LOGGER_MODE=${r.mode === 'exclusive' ? 'exclusive' : 'tee'}`,
    `LOGGER_LEVEL=${r.level || 'info'}`,
  ].join('\n');
  const steps = [
    {
      title: 'Tải SDK (không cần npm/pip, không phụ thuộc gói nào)',
      code: `cd <thư mục service>\ncurl -fsSL ${base}/sdk/tdv-logger.tgz | tar xz     # tạo thư mục ./tdv-logger`,
    },
    {
      title: 'Thêm các dòng sau vào file .env ở thư mục chạy app (tạo file nếu chưa có)',
      code: env,
      note: 'SDK tự đọc các dòng LOGGER_* trong .env lúc khởi động; app không cần nạp dotenv.',
    },
  ];
  if (lang === 'node') {
    steps.push({
      title: 'Nạp SDK khi chạy app — không sửa code',
      code: [
        '# chạy trực tiếp',
        'NODE_OPTIONS="--require $PWD/tdv-logger/node/register.js" node <file khởi động>',
        '',
        '# hoặc với pm2',
        'pm2 restart <tên app> --node-args="--require $PWD/tdv-logger/node/register.js" && pm2 save',
      ].join('\n'),
      note: 'SDK bắt console.*, pino, Nest Logger và mọi thứ ghi ra stdout/stderr. Chế độ tee giữ nguyên output cũ.',
    });
  } else if (lang === 'python') {
    steps.push({
      title: 'Nạp SDK khi chạy app — không sửa code',
      code: [
        '# chạy trực tiếp (uvicorn, gunicorn, python …)',
        'PYTHONPATH="$PWD/tdv-logger/python/autoload:$PWD/tdv-logger/python" uvicorn app.main:app',
        '',
        '# hoặc bền qua mọi lần deploy: một file .pth trong venv',
        'echo "$PWD/tdv-logger/python" > "$(.venv/bin/python -c \'import site;print(site.getsitepackages()[0])\')/zz_tdv_logger.pth"',
        'echo "import tdv_logger; tdv_logger.install()" >> "$(.venv/bin/python -c \'import site;print(site.getsitepackages()[0])\')/zz_tdv_logger.pth"',
      ].join('\n'),
      note: 'SDK móc vào module logging chuẩn: mọi logger.debug/info/... đều được gửi.',
    });
  } else {
    steps.push({
      title: `Chưa có SDK cho ${lang || 'ngôn ngữ này'}: gửi thẳng qua HTTP`,
      code: [
        `curl -X POST ${base}/api/v1/logs \\`,
        '  -H "content-type: application/json" -H "x-api-key: $LOGGER_API_KEY" \\',
        `  -d '{"records":[{"id":"'$(uuidgen)'","level":"error","message":"thử từ ${service.name}"}]}'`,
      ].join('\n'),
      note: 'Định dạng đầy đủ: mục 4 trong CONTRACT.md của repo logger.',
    });
  }
  steps.push({
    title: 'Khởi động lại service rồi quay lại trang này',
    code: '',
    note: 'Trang chuyển sang "Đã kết nối" khi Logger nhận được log đầu tiên.',
  });
  return { env, steps, frameworkNote: FRAMEWORK_NOTES[r.framework] || '' };
}
