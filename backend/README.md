# Backend

NestJS 12 (ES module), TypeORM 1.x, PostgreSQL 16, test bằng Vitest, lint bằng oxlint.

## Lệnh thường dùng

| Lệnh | Việc |
|---|---|
| `npm run start:dev` | Chạy dev, tự reload |
| `npm test` | Unit test (`src/**/*.spec.ts`, `test/load/*.spec.ts`) |
| `npm run test:e2e` | E2E test (`test/`), cần database đang chạy |
| `npm run load:concurrent` | Bắn 1.000 lệnh chuyển khoản cùng lúc rồi kiểm tra nhất quán, xem [mục dưới](#test-chuyển-tiền-đồng-thời) |
| `npm run load:k6:prepare` | Tạo tài khoản và token cho load test k6, xem [mục dưới](#load-test-tải-đều-bằng-k6) |
| `npm run lint` / `npm run format` | Kiểm tra / định dạng code |
| `npm run migration:run` | Chạy migration chưa chạy |
| `npm run migration:revert` | Hoàn tác migration gần nhất |
| `npm run migration:generate -- src/database/migrations/TenMigration` | Sinh migration từ thay đổi entity |
| `npm run seed` | Tạo dữ liệu mẫu (bỏ qua nếu đã có dữ liệu) |
| `npm run db:reset` | Xóa sạch, chạy lại migration và seed |

Các lệnh migration và seed chạy trên bản build trong `dist/`, nên đã tự `npm run build` trước.

## Cấu trúc

```
src/
  main.ts, app.module.ts, app.setup.ts   khởi động, prefix /api, validation, Swagger
  common/        định dạng lỗi chung, requestId, AppException, quy ước tiền
  database/      cấu hình TypeORM, danh sách entity, migrations/, seed.ts
  auth/          đăng ký, đăng nhập, JWT, guard              (TV2)
  users/         user, API admin                             (TV2)
  accounts/      tài khoản, số dư, sinh số tài khoản         (TV3)
  transactions/  chuyển khoản, lịch sử, sổ cái, idempotency  (TV3)
test/            e2e test
  load/          test chuyển tiền đồng thời và load test k6, chạy bằng node, không thuộc e2e
```

API nào chưa làm đang trả `501 NOT_IMPLEMENTED`. Tìm `TODO(TV2)`, `TODO(TV3)` để thấy việc cần làm.

## Test chuyển tiền đồng thời

Việc "Test 1.000 lệnh đồng thời" tuần 10. Script `test/load/concurrent-transfers.ts` gửi 1.000 lệnh chuyển khoản cùng lúc vào backend đang chạy:

| Kịch bản | Số lệnh | Mục đích |
|---|---|---|
| `cross` | 546 | 42 user chuyển chéo, có cặp A→B và B→A cùng lúc |
| `hot` | 294 | 42 user cùng chuyển vào một tài khoản |
| `insufficient` | 160 | 8 user có 50.000đ chuyển 20 lệnh 20.000đ, mỗi user chỉ 2 lệnh thành công |

Mỗi user gửi 20 lệnh, dưới ngưỡng 30 lệnh/phút, nên không phải nới `RATE_LIMIT_TRANSFER_PER_MIN`. Kết quả đúng là 856 completed, 144 failed.

**Chạy:**

```bash
docker compose up -d db
npm run migration:run && npm run db:app-user && npm run seed   # DB mới
npm run build && node dist/main.js                             # terminal khác, cổng PORT trong .env
npm run load:concurrent
```

- Cần Node 22.18 trở lên để chạy thẳng file `.ts`.
- Script không đăng nhập: tạo user, tài khoản trực tiếp trong DB bằng `DB_APP_USER`, ký JWT bằng `JWT_SECRET`, nên `JWT_SECRET` phải trùng với backend. Tiền nạp qua API nạp tiền của Operator, đối soát chạy qua API bằng token admin: DB phải có Operator và Admin (`npm run seed`).
- Chỉ chạy khi backend và DB ở localhost. Mỗi lần chạy thêm 51 user `load-<runId>-…` vào DB, không xóa được vì đã có sổ cái.
- Không chạy e2e cùng lúc: cột `deadlocks` tính cho cả database.

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `LOAD_BASE_URL` | `http://127.0.0.1:$PORT` | Địa chỉ backend. Backend trong docker compose: `http://127.0.0.1:3000`, nhớ `docker compose up -d --build backend` để có bản mới |
| `LOAD_RESULTS_DIR` | `load-results` | Thư mục ghi kết quả, đã có trong `.gitignore` |
| `LOAD_NOTE` | | Ghi chú môi trường vào file JSON, ví dụ `"backend docker, worker bật"` |
| `LOAD_ALLOW_REMOTE` | | `true` để chạy với DB, backend không ở localhost. Chỉ dùng cho môi trường test |

Script gọi `127.0.0.1`, đổi cả `localhost` trong `LOAD_BASE_URL` sang `127.0.0.1`. `localhost` có cả `::1` và `127.0.0.1`, Node chỉ cho mỗi địa chỉ 250 ms để kết nối, trong khi vòng gửi 1.000 lệnh chiếm event loop lâu hơn thế, nên hàng trăm lệnh hỏng `ETIMEDOUT` ở phía client.

**Kết quả** ghi vào `load-results/<runId>.*`:

- `.csv`: mỗi lệnh một dòng gồm kịch bản, hai tài khoản, số tiền, HTTP status, mã lỗi, id giao dịch, thời điểm rời client (`startOffsetMs`), latency.
- `.json`: p50, p95, p99 toàn bộ và theo kịch bản (nearest-rank, chỉ tính lệnh có response), số lệnh và tỷ lệ theo mã, môi trường chạy, kết quả 8 kiểm tra:
  1. Tổng số dư mọi tài khoản bằng 0.
  2. Không có số dư âm, trừ tài khoản quỹ.
  3. `completed + failed` của lần chạy bằng số lệnh gửi.
  4. `completed` bằng số response 201.
  5. `failed` bằng số response 422 lỗi nghiệp vụ.
  6. Kết quả đúng kịch bản 856/144.
  7. Đối soát trả `ok`.
  8. Cột `deadlocks` của `pg_stat_database` trước và sau bằng nhau, đọc sau 12 giây vì PostgreSQL ghi thống kê trễ.

Lỗi mạng ghi dạng `NETWORK_ERROR:<mã gốc>`. Lệch kiểm tra 3 mà 4, 5 vẫn đạt thì lệnh không tới server. Lệch kiểm tra 4 thì server đã xử lý nhưng client không nhận được response.

Mã thoát: 0 khi mọi kiểm tra đạt, 2 khi có kiểm tra trượt, 1 khi script lỗi.

Kết quả 5 lần chạy và các phát hiện: [docs/phase2/ket-qua-chuyen-tien-dong-thoi.md](../docs/phase2/ket-qua-chuyen-tien-dong-thoi.md).

## Load test tải đều bằng k6

Việc "Load test with latency / error metrics" (SRS mục hiệu năng). Khác test chuyển tiền đồng thời ở trên: k6 gửi đều một số request mỗi giây trong vài phút, đo latency và tỷ lệ lỗi ở từng mức tải. Mục tiêu SRS: chuyển tiền p95 dưới 300 ms, đọc dưới 200 ms, ở 60 request/giây.

- `test/load/k6-prepare.ts`: tạo 42 tài khoản, mỗi tài khoản 100 triệu, ghi token ra `load-results/k6-users-<runId>.json`. Cùng cách làm và cùng giới hạn localhost với `concurrent-transfers.ts`.
- `test/load/k6/steady.js`: tải mở `constant-arrival-rate`, 30% chuyển tiền, 40% `GET /accounts/me`, 30% `GET /transactions`. Ngưỡng SRS khai báo trong `thresholds`, k6 báo ĐẠT hoặc TRƯỢT.

**Chạy** (k6 trong Docker, không cần cài):

```bash
# Backend phải nới rate limit chuyển tiền: 42 user gánh tải của rất nhiều người dùng thật
RATE_LIMIT_TRANSFER_PER_MIN=100000 node dist/main.js     # terminal khác
npm run load:k6:prepare
MSYS_NO_PATHCONV=1 docker run --rm -v "$(pwd -W):/work" -w /work grafana/k6 run --quiet \
  -e USERS_FILE=/work/load-results/k6-users-<runId>.json \
  -e BASE_URL=http://host.docker.internal:3000 \
  -e RATE=60 -e DURATION=2m \
  -e SUMMARY_FILE=/work/load-results/k6-r060.json \
  test/load/k6/steady.js
```

Trên Linux, macOS thay `$(pwd -W)` bằng `$(pwd)`, bỏ `MSYS_NO_PATHCONV=1`, và thêm `--add-host=host.docker.internal:host-gateway`.

Chạy vào server thật (EC2) thì dùng `test/load/k6/remote/`: tạo user qua API thay vì ghi DB, xem [README](test/load/k6/remote/README.md).

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `RATE` | `60` | Request mỗi giây. SRS đo ở 12, 60, 120 |
| `DURATION` | `2m` | Thời gian chạy |
| `HOT` | | `1` để mọi lệnh chuyển dồn vào một tài khoản |
| `TRANSFER_SHARE` | `0.3` | Tỷ lệ request chuyển tiền |
| `SUMMARY_FILE` | `load-results/k6-summary.json` | File kết quả: p50, p95, p99 theo loại request, tỷ lệ lỗi, throughput, kết quả ngưỡng |

Token tự ký sống 30 phút, quá thì chạy lại `npm run load:k6:prepare`. Kết quả đo và phân tích: [docs/phase2/ket-qua-load-test.md](../docs/phase2/ket-qua-load-test.md).

## Quy ước code

- **Lỗi:** mọi lỗi trả về `{ code, message, requestId, details? }`. Lỗi nghiệp vụ dùng
  `throw new AppException('INSUFFICIENT_FUNDS', 'Số dư không đủ', HttpStatus.UNPROCESSABLE_ENTITY)`.
- **Tiền:** cột `numeric(18,2)`, trong code là `string`. Không đổi sang `number` để cộng trừ.
  Cộng trừ số dư bằng SQL trong DB transaction. Xem `common/money.ts` và hàm `changeBalance` trong `database/seed.ts`.
- **Validation:** mọi body và query đi qua DTO với class-validator. Trường lạ bị từ chối.
- **Import:** project dùng ES module, import file nội bộ phải có đuôi `.js`, ví dụ `import { X } from './x.js'`.
- **Entity mới:** thêm vào `database/entities.ts`, rồi sinh migration. Không bật `synchronize`.
- **Quan hệ giữa entity:** dùng `Relation<T>` và tên entity dạng chuỗi, ví dụ `@ManyToOne('Account')`, để tránh lỗi import vòng.
