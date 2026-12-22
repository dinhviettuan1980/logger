# Hợp đồng SDK ↔ Logger (v1)

Mọi SDK (Node, Python, sau này Java) phải theo đúng tài liệu này. Server kiểm tra dữ liệu theo đúng các quy tắc ở đây.

## 1. Danh tính

- Mỗi service có **khóa riêng** (`lgk_` + 40 ký tự base62). Logger chỉ lưu SHA-256 của khóa.
- Logger xác định service **theo khóa**. Trường `service` trong payload chỉ để đối chiếu: nếu khác tên gắn với khóa,
  log vẫn được ghi cho service của khóa và phản hồi có cảnh báo `service_mismatch` (SDK phải in cảnh báo này ra).
- Một service có tối đa 2 khóa active cùng lúc (để xoay vòng).
- Service có công tắc **on/off** trên Logger. Khi tắt, Logger trả `403 service_disabled`.

## 2. Cấu hình (chỉ qua biến môi trường)

SDK đọc biến môi trường; nếu thiếu thì đọc các dòng `LOGGER_*` trong file `.env` ở thư mục chạy
(hoặc file chỉ định bởi `LOGGER_ENV_FILE`). Biến môi trường thật luôn được ưu tiên.

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `LOGGER_URL` | — (bắt buộc) | Địa chỉ Logger, ví dụ `http://localhost:8060` |
| `LOGGER_API_KEY` | — (bắt buộc) | Khóa của service |
| `LOGGER_SERVICE` | — | Tên service (chỉ để đối chiếu, xem mục 1) |
| `LOGGER_ENV` | `NODE_ENV` / `development` | production, staging, dev… |
| `LOGGER_MODE` | `tee` | `tee`: giữ output cũ và gửi thêm về Logger. `exclusive`: chỉ gửi về Logger |
| `LOGGER_LEVEL` | `info` | Mức tối thiểu được gửi: trace, debug, info, warn, error, fatal |
| `LOGGER_ENABLED` | `true` | `false` để tắt SDK ở phía service |
| `LOGGER_CAPTURE_UNCAUGHT` | `true` | Ghi lỗi chưa xử lý làm sập tiến trình |
| `LOGGER_CAPTURE_STDOUT` | `true` | (Node) bắt mọi thứ ghi ra stdout/stderr: pino, Nest, morgan… |
| `LOGGER_CAPTURE_CONSOLE` | `true` | (Node) bắt `console.*` |
| `LOGGER_EXCLUDE` | — | (Python) danh sách tiền tố tên logger không gửi, ví dụ `uvicorn.access,sqlalchemy` |
| `LOGGER_BATCH_SIZE` | `200` | Số bản ghi tối đa mỗi lô (≤ 500) |
| `LOGGER_FLUSH_MS` | `2000` | Chu kỳ gửi |
| `LOGGER_QUEUE_MAX` | `2000` | Sức chứa hàng đợi trong RAM |
| `LOGGER_TIMEOUT_MS` | `5000` | Timeout mỗi request |
| `LOGGER_SPOOL_DIR` | `<tmp>/tdv-logger/<service>` | Thư mục spool |
| `LOGGER_SPOOL_MAX_MB` | `50` | Dung lượng spool tối đa |
| `LOGGER_DEBUG` | `false` | In thông tin khởi động của SDK |

## 3. Hành vi bắt buộc của SDK

1. **Không bao giờ làm app chậm hay sập.** Ghi log chỉ là đẩy vào hàng đợi trong RAM. Mọi lỗi của SDK đều bị nuốt.
   Việc gửi chạy nền (Node: timer `unref`; Python: thread daemon).
2. **Thiếu `LOGGER_URL` hoặc `LOGGER_API_KEY`** → SDK tắt, in đúng **một** cảnh báo, app chạy như chưa có SDK.
3. **Hàng đợi đầy** → bỏ bản ghi cũ nhất có mức < warn trước; chỉ khi toàn lỗi mới bỏ lỗi cũ nhất. Đếm số bỏ
   và gửi kèm trong `sdk.dropped`.
4. **Gom lô**: gửi khi đủ `LOGGER_BATCH_SIZE` hoặc sau `LOGGER_FLUSH_MS`. Mỗi lần chỉ một request đang bay.
   Body > 1 KB thì nén gzip (`content-encoding: gzip`).
5. **Xử lý phản hồi**:

   | Mã | SDK làm gì |
   |---|---|
   | `202` | Xong. Nếu có `warnings: ["service_mismatch"]` thì in cảnh báo (tối đa 10 phút/lần). Sau đó gửi lại spool |
   | `400` | Bỏ lô, in cảnh báo, không thử lại |
   | `401` | Khóa sai/bị thu hồi: in **ERROR** rõ ràng, ghi lô vào spool, tạm dừng 5 phút |
   | `403` | Service đang tắt: bỏ lô, tạm dừng 60 giây. Ở `exclusive`, in trả các bản ghi đã nuốt ra console |
   | `413` | Chia đôi lô rồi gửi lại |
   | `429`, `5xx`, lỗi mạng, timeout | Thử lại sau 1s, 2s, 4s (±20%); vẫn lỗi thì ghi spool, tạm dừng 10 giây |

6. **Spool**: mỗi lần ghi là một file `spool-<pid>-<ms>-<seq>.ndjson` (mỗi dòng một bản ghi). Muốn gửi lại thì
   đổi tên file thành `…​.sending-<pid>` để nhận nó (tránh hai tiến trình gửi trùng), gửi xong thì xóa. File
   `.sending-*` cũ hơn 10 phút (tiến trình đã chết) được trả lại. Spool vượt `LOGGER_SPOOL_MAX_MB` thì xóa file cũ nhất.
   Khi thoát tiến trình, phần còn trong hàng đợi được ghi spool đồng bộ.
7. **`exclusive`** chỉ nuốt output khi bản ghi thật sự được nhận (đúng mức, service không tắt, khóa hợp lệ).
   Bản ghi dưới `LOGGER_LEVEL` vẫn in ra như cũ.
8. **Che dữ liệu nhạy cảm** trong `attributes`: khóa chứa `pass`, `secret`, `token`, `authorization`, `cookie`,
   `api_key`, `credential` → `"[redacted]"`.
9. SDK **không tự gửi log của chính nó** (cảnh báo của SDK ghi thẳng ra stderr gốc).

## 4. API nhận log

`POST /api/v1/logs`, header `x-api-key: <khóa>`, `content-type: application/json`, tùy chọn `content-encoding: gzip`.
Body tối đa 5 MB sau giải nén.

```json
{
  "service": "getjob-apps-api",
  "sdk": { "name": "tdv-logger-node", "version": "0.1.0", "language": "node", "runtime": "v20.11.0", "host": "vps", "pid": 123, "dropped": 0 },
  "records": [
    {
      "id": "0b9c2c1e-6f0e-4c35-9d0c-1c0f3b7d2a11",
      "ts": "2026-12-22T10:00:00.123Z",
      "level": "error",
      "message": "cannot read foo of undefined",
      "logger": "app.orders",
      "environment": "production",
      "host": "vps",
      "exception": { "type": "TypeError", "message": "…", "stacktrace": "TypeError: …\n    at …" },
      "http": { "method": "GET", "path": "/orders/1", "route": "/orders/:id", "status": 500 },
      "request_id": "req-1",
      "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
      "user": "u_42",
      "fingerprint": null,
      "attributes": { "order_id": 1 }
    }
  ]
}
```

- `records`: 1–500 bản ghi (body là mảng trần cũng được chấp nhận).
- `id`: UUID do SDK sinh. Dùng để **bỏ trùng** khi gửi lại; phạm vi bỏ trùng là (service, id).
  Thiếu thì server tự sinh (mất khả năng bỏ trùng, có cảnh báo `missing_id`); sai định dạng thì từ chối bản ghi.
- `ts`: ISO-8601. Thiếu/sai hoặc lệch tương lai quá 5 phút → lấy giờ server.
- `level`: một trong `trace debug info warn error fatal` (chấp nhận `warning`, `critical`, số kiểu pino 10–60).
- `message`: bắt buộc (thiếu thì lấy `exception.type: exception.message`).
- Trường quá dài bị **cắt**, không bị từ chối: message 8 KB, stacktrace 64 KB, attributes 16 KB.
- `fingerprint`: để trống thì server tự tính cho mức ≥ error (loại lỗi + 5 frame đầu của code ứng dụng, bỏ số dòng
  và thư mục; không có stack thì dùng message đã thay số/uuid bằng ký hiệu).

Phản hồi:

```json
202 { "accepted": 1, "duplicates": 0, "rejected": [ { "index": 2, "reason": "invalid_id" } ], "warnings": [] }
401 { "error": "invalid_key" }
403 { "error": "service_disabled" }
400 { "error": "invalid_body" }
413 { "error": "too_many_records", "max": 500 }
```

`202` nghĩa là "đã nhận" (chưa hứa "đã ghi xong"). Nhờ vậy sau này có thể chèn queue vào giữa mà không phải đổi SDK.

`GET /api/v1/health` → `{ "ok": true }`.
