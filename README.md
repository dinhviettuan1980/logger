# Logger

Nhận, lưu và xem log tập trung cho các backend service nội bộ (các repo `dinhviettuan1980/*`).

- **Tự liệt kê service**: quét các repo trên máy, nhận ra backend Node (Fastify, Nest, Express, ws), Python (FastAPI,
  Flask…), Java (Spring Boot, Quarkus) và Go. Mỗi service có **công tắc on/off**.
- **Không sửa code service**: SDK Node bắt mọi thứ ghi ra stdout/stderr (console, pino của Fastify, Nest Logger…);
  SDK Python móc vào module `logging` chuẩn (kể cả log của uvicorn). Gửi **song song** với output cũ (`tee`) hoặc
  **chỉ về Logger** (`exclusive`).
- **Mỗi service một khóa**: Logger xác định service theo khóa, chỉ lưu hash của khóa. Có xoay vòng (2 khóa) và thu hồi.
  `logger-cli install` ghi khóa thẳng vào `.env` của service, không phải chép tay.
- **Không bao giờ làm app chậm/sập**: gửi nền theo lô, thử lại có giãn cách, Logger tắt thì ghi spool rồi gửi bù.
- Giao diện: danh sách service + tích hợp, xem/lọc/tìm log (theo dõi trực tiếp), gom nhóm lỗi theo fingerprint.
- Thời hạn giữ: debug 3 ngày, info 7 ngày, warn/error 30 ngày (đổi được), job dọn chạy mỗi giờ.

Hợp đồng giữa SDK và server: [CONTRACT.md](CONTRACT.md).

## Chạy

**Docker** (Logger + Postgres):

```bash
docker compose up -d --build        # → http://localhost:8060
```

**Không Docker** (Node ≥ 18.17 + PostgreSQL ≥ 13 có sẵn, ví dụ trên VPS):

```bash
cd server && npm ci
cp .env.example .env                # sửa DATABASE_URL, PUBLIC_URL, SDK_DIR…
npm start                           # tự chạy migration
# hoặc: pm2 start ../ecosystem.config.cjs && pm2 save
```

**VPS tuandv.id.vn** (đang chạy): pm2 `logger-db` (Postgres 16 riêng, unix socket `~/logger-pg/run`) và
`logger` (127.0.0.1:8060). Cập nhật: `cd ~/logger && git pull && pm2 restart logger`. Các bước dựng: `deploy/ecosystem.vps.cjs`.
Giao diện qua SSO: chạy một lần `sudo bash ~/logger/deploy/nginx-install.sh` → `https://tuandv.id.vn/logger/`
(ADMIN_TOKEN trong `~/logger/server/.env`). Trước khi có nginx: `ssh -L 8060:127.0.0.1:8060 pc1@<vps>` rồi mở http://localhost:8060.

Bật SDK cho một app pm2 mà không đổi biến môi trường của nó:
`pm2 restart <app> --node-args="--require /home/pc1/logger/sdks/node/register.js" && pm2 save`.
App Python trong venv (deploy chạy `pm2 restart --update-env` nên không dựa vào PYTHONPATH của pm2): ghi khóa vào file
riêng `logger-cli install <id> --dotenv ~/logger-env/<id>.env`, rồi tạo `<venv>/lib/python3.X/site-packages/zz_tdv_logger.pth`:

```
/home/pc1/logger/sdks/python
import os; os.environ.setdefault('LOGGER_ENV_FILE', '/home/pc1/logger-env/<id>.env'); import tdv_logger; tdv_logger.install()
```

Python chạy dòng `import` trong file `.pth` mỗi khi khởi động venv đó. Gỡ: xóa file `.pth` rồi `pm2 restart <app>`.

## Bật log cho một service

1. Mở trang **Service** → **Quét lại repo** (hoặc `node server/bin/logger-cli.js scan`).
2. Gạt công tắc của service. Lần bật đầu tiên Logger tạo khóa và hiện cửa sổ **Tích hợp** (khóa chỉ hiện một lần).
3. Cách nhanh nhất là để CLI ghi khóa vào `.env` của service:

   ```bash
   node server/bin/logger-cli.js install getjob-apps-api --dotenv ~/GetJob/apps/api/.env
   ```

   Chạy lại lệnh này = xoay vòng khóa (khóa cũ trong file đó bị thu hồi).
4. Nạp SDK khi chạy service (không sửa code):

   ```bash
   # Node (pm2 ecosystem env / systemd / shell)
   NODE_OPTIONS="--require /đường/dẫn/logger/sdks/node/register.js"
   # Python (uvicorn, gunicorn, python …)
   PYTHONPATH="/đường/dẫn/logger/sdks/python/autoload:/đường/dẫn/logger/sdks/python"
   ```

   SDK tự đọc các dòng `LOGGER_*` trong `.env` ở thư mục chạy, nên không cần sửa cách app nạp dotenv.
5. Khởi động lại service. Log xuất hiện ở trang **Log**; cột "Log gần nhất" của service có thông tin SDK.

Tắt công tắc: Logger từ chối log của service đó (403). SDK ngừng gửi và kiểm tra lại mỗi 60 giây; app vẫn chạy bình thường.

## Cấu trúc

```
CONTRACT.md            hợp đồng SDK ↔ Logger (biến môi trường, hành vi, API)
server/                Fastify + PostgreSQL
  src/ingest.js        POST /api/v1/logs (xác thực khóa, bỏ trùng, gzip)
  src/admin.js         API cho giao diện: service, khóa, log, nhóm lỗi
  src/scanner.js       quét repo, nhận diện service
  src/retention.js     dọn log theo thời hạn giữ
  public/              giao diện (JS thuần, không cần build)
  bin/logger-cli.js    list | scan | enable | disable | install
  migrations/          SQL
sdks/node/             SDK Node (CommonJS, không phụ thuộc gói nào)
sdks/python/           SDK Python (chỉ thư viện chuẩn), autoload/sitecustomize.py
```

## Test

```bash
cd server && npm test
cd sdks/node && npm test
cd sdks/python && python3 -m unittest discover tests
```

## Chưa làm

- SDK Java (Spring Boot/Quarkus) và Go: hiện có thể gửi thẳng HTTP theo CONTRACT.md.
- Nhận OTLP/syslog; chia partition bảng `logs` theo ngày khi lượng log lớn.
- Báo động (Telegram) khi có nhóm lỗi mới.
