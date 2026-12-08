# Database (Phase 1)

PostgreSQL 16. Schema tạo bởi các migration trong `backend/src/database/migrations/`: `InitSchema` tạo bảng, `EnforceTransferLedgerIntegrity` và `RestrictLedgerMutation` thêm trigger và phân quyền bảo vệ sổ cái, `AddOperatorAuditorRoles` thêm vai trò operator, auditor (F1 Phase 2), `CreateAuditLogs` tạo bảng audit log (F2), `CreateOutboxEvents` tạo hàng đợi sự kiện cho worker (F5), `CreateReconciliationReports` tạo bảng báo cáo đối soát (F7), `CreateLoginAttempts` tạo bảng đếm lần đăng nhập sai (F9), `CreateFraudFlags` tạo bảng cảnh báo giao dịch bất thường (F6), `AddPhoneAndOtpCodes` thêm SĐT và mã OTP (F11), `CreateNotifications` tạo hộp thông báo (F13).

```mermaid
erDiagram
  users ||--o{ accounts : "sở hữu"
  users ||--o{ audit_logs : "tác nhân"
  accounts ||--o{ transactions : "gửi / nhận"
  transactions ||--|{ ledger_entries : "2 bút toán"
  accounts ||--o{ ledger_entries : ""
  users ||--o{ idempotency_keys : ""
  transactions |o--o| idempotency_keys : ""
  users ||..o{ login_attempts : "theo SĐT hoặc email của user"
  transactions ||--o{ fraud_flags : "cảnh báo"
  users |o--o{ fraud_flags : "xử lý"
  users ||--o{ notifications : "nhận"
  transactions ||--o{ notifications : ""
```

## Các bảng

| Bảng | Cột chính | Ghi chú |
|---|---|---|
| `users` | id, full_name, email, password_hash, phone, role, status | role: customer, operator, auditor, admin. status: active, locked. **F11: `email` nullable** (khách đăng ký bằng SĐT có thể không có email), `phone` E.164 không dấu 11 chữ số (vd. `84901234567`), unique **partial** `WHERE phone IS NOT NULL` — staff không có SĐT, nhiều dòng NULL không vi phạm. Operator, auditor là nhân viên ngân hàng, không có tài khoản ngân hàng, chỉ tạo bằng seed |
| `accounts` | id, user_id, account_number, balance, currency, status, is_system, version | status: active, frozen, closed |
| `transactions` | id, type, status, from_account_id, to_account_id, amount, description, failure_reason, initiated_by, completed_at | type: transfer, deposit. status: processing, completed, failed. Từ UC1 nạp tiền: `initiated_by` của giao dịch `deposit` là id operator thực hiện nạp |
| `ledger_entries` | id, transaction_id, account_id, direction, amount, balance_after | Sổ cái kép, chỉ thêm dòng |
| `idempotency_keys` | (user_id, key), request_hash, transaction_id, response_code, response_body, expires_at | Chống gửi trùng. `request_hash` gồm toàn bộ nội dung nghiệp vụ (nạp tiền còn gồm accountId từ URL) — khác nội dung là `409 IDEMPOTENCY_CONFLICT` |
| `audit_logs` | id, actor_id, actor_role, action, target_type, target_id, request_id, ip, metadata (jsonb), created_at | Nhật ký kiểm toán (F2). **Chỉ thêm dòng**, xem chi tiết bên dưới |
| `outbox_events` | id, event_type, payload (jsonb), status, attempts, available_at, last_error, created_at, processed_at | Hàng đợi sự kiện cho worker (F5). status: pending, done, failed. Xem chi tiết bên dưới |
| `reconciliation_reports` | id, trigger, triggered_by, status, accounts_checked, mismatched_accounts, total_balance, transactions_checked, invalid_transactions, details (jsonb), duration_ms, run_at | Kết quả đối soát (F7). App chỉ có `SELECT`, `INSERT`, xem chi tiết bên dưới |
| `login_attempts` | id, email_norm, ip, success, created_at | Bằng chứng các lần thử đăng nhập để khóa đăng nhập sai nhiều lần (F9). **Chỉ thêm dòng** bằng quyền: `banking_app` chỉ có `SELECT, INSERT`, không cần trigger. Index `(email_norm, created_at DESC)`. Không có FK tới users để vẫn ghi được cả identifier không tồn tại. *Từ F12: cột `email_norm` là khóa của bộ đếm theo tài khoản: SĐT E.164 của user, không có SĐT thì email (chữ thường). Identifier không khớp tài khoản nào thì ghi identifier đã chuẩn hóa. Schema không đổi* |
| `otp_codes` | id, phone, code_hash, purpose, attempts, consumed_at, expires_at, request_ip, created_at | Mã OTP đăng ký bằng SĐT (F11). Mã lưu bcrypt hash, dùng một lần (`consumed_at`), sai 5 lần thì vô hiệu (`attempts`). `banking_app` có `SELECT, INSERT, UPDATE` (tăng attempts, đánh dấu consumed_at), không có DELETE — dòng cũ vô hại vì mọi truy vấn lọc theo `expires_at`/`consumed_at`. Index `(phone, created_at DESC)` |
| `fraud_flags` | id, transaction_id, rule_code, score, status, reviewed_by, reviewed_at, note, created_at | Cảnh báo giao dịch bất thường (F6), mỗi luật trúng một dòng. status: open, confirmed, dismissed. Xem chi tiết bên dưới |
| `notifications` | id, user_id, type, transaction_id, data (jsonb), read_at, created_at | Hộp thông báo (F13). type: `TRANSFER_RECEIVED`, `DEPOSIT_RECEIVED`. Xem chi tiết bên dưới |

## Quy tắc quan trọng

- **Tiền:** `numeric(18,2)`, không dùng float.
- **Sổ cái kép:** mỗi giao dịch completed có đúng 1 dòng `debit` cho tài khoản gửi và 1 dòng `credit` cho tài khoản nhận, cùng số tiền.
- **Tài khoản quỹ** `000000000000` (`is_system = true`) là nguồn tiền khi nạp tiền, được phép âm. Vì vậy tổng số dư mọi tài khoản luôn bằng 0. Dùng để kiểm tra nhanh: `SELECT sum(balance) FROM accounts;`
- **Ràng buộc trong DB**, là lớp bảo vệ cuối cùng nếu code có lỗi:
  - số dư tài khoản thường không âm
  - số tiền giao dịch lớn hơn 0
  - tài khoản gửi khác tài khoản nhận
  - số tài khoản đúng 12 chữ số
  - mỗi giao dịch không có 2 dòng sổ cái cùng chiều
- **Idempotency:** khóa chính `(user_id, key)` đảm bảo cùng user gửi cùng key chỉ được ghi một lần.
- **Giao dịch failed (TV3, F4):**
  - Lỗi `INSUFFICIENT_FUNDS`, `SENDER_ACCOUNT_NOT_ACTIVE`, `TARGET_ACCOUNT_NOT_ACTIVE` sau khi rollback được lưu thành `transactions.status = failed`, `failure_reason` là mã lỗi, `completed_at` null. Trigger sổ cái chỉ kiểm tra giao dịch `completed`, nên giao dịch `failed` không có dòng `ledger_entries` nào.
  - Lưu trong transaction riêng, cùng với `idempotency_keys` (`response_code = 422`, `transaction_id` trỏ tới giao dịch failed) và audit log `transfer_failed`.
  - Trước khi `INSERT transactions`, khóa `FOR KEY SHARE` hai tài khoản theo đúng thứ tự số tài khoản mà lệnh chuyển dùng. Khóa ngoại tự khóa theo thứ tự from rồi to, có thể ngược thứ tự `FOR UPDATE` của lệnh chuyển chiều kia và gây deadlock.
- **Sổ cái chỉ thêm dòng (TV3):**
  - Trigger chặn `UPDATE`, `DELETE`, `TRUNCATE` trên `ledger_entries`.
  - Trigger kiểm tra lúc commit: giao dịch transfer `completed` phải có đúng 1 dòng debit, 1 dòng credit, đúng số tiền và đúng tài khoản. Sai thì cả transaction bị hủy.
- **Khóa tài khoản ngân hàng (TV2, F3):** operator khóa (`frozen`) khi nghi ngờ gian lận — user vẫn đăng nhập, xem số dư được, nhưng không chuyển đi và không nhận tiền (transfer chặn sẵn mọi trạng thái khác `active`). Chỉ nhận `frozen`/`active` qua API, tài khoản quỹ `000000000000` không đổi được, tài khoản đã `closed` là trạng thái cuối (`ACCOUNT_CLOSED`), `reason` bắt buộc khi khóa, và mọi thao tác ghi audit log trong cùng DB transaction. Trạng thái đọc với khóa dòng `pessimistic_write` nên hai operator đổi cùng lúc không sinh log trùng.
- **Khóa đăng nhập sai nhiều lần (TV2, F9):**
  - Mỗi lần thử đăng nhập ghi 1 dòng `login_attempts` (`success` đúng/sai). Sai mật khẩu đủ **5 lần liên tiếp sau lần thành công gần nhất, trong cửa sổ 15 phút** → đăng nhập bị chặn (`423 LOGIN_TEMPORARILY_LOCKED`) cho đến khi lần sai cũ nhất rời khỏi cửa sổ.
  - Đếm bằng truy vấn có điều kiện `created_at > max(created_at) WHERE success = true` — đăng nhập thành công giữa chừng đưa bộ đếm về 0 mà không cần xóa dòng cũ, nên không cần job dọn.
  - Người biết đúng mật khẩu nhưng bị khóa user (`USER_LOCKED`) không ghi dòng nào vào `login_attempts` — không phải lần đoán.
  - Mọi lần chặn ghi audit log `auth_login_locked`; kiểm tra khóa chạy **trước** bcrypt để kẻ đoán mật khẩu không tiêu tốn CPU bcrypt của hệ thống.
- **Audit log chỉ thêm dòng (TV2, F2):**
  - `banking_app` chỉ có `SELECT`, `INSERT` trên `audit_logs`; `PUBLIC` bị `REVOKE ALL`.
  - Trigger chặn `UPDATE`, `DELETE`, `TRUNCATE` kể cả với owner, trừ khi thành viên role `audit_maintainer` bật `app.audit_maintenance` trong transaction.
  - `request_id` là varchar(64) vì `RequestIdMiddleware` chấp nhận header `X-Request-Id` do client gửi; khi ghi log ngoài request (worker) giá trị là `no-request-context`.
  - Log của thao tác có thay đổi dữ liệu (khóa/mở user, đăng ký) ghi **trong cùng DB transaction** với thao tác đó; đăng nhập thành công/thất bại không có transaction bao ngoài nên ghi độc lập.
  - Không bao giờ ghi mật khẩu, token vào `metadata`.
  - Thêm action mới không cần migration (cột varchar), đặt trong enum `AuditAction` của `audit-log.entity.ts`.
- **Outbox (TV3, F5, ADR 007):**
  - Chuyển khoản thành công ghi sự kiện `TRANSFER_COMPLETED` bằng `OutboxService.enqueue(manager, ...)` **trong cùng DB transaction**: rollback thì không có sự kiện, commit thì sự kiện không mất. Giao dịch `failed` và gửi lại cùng `Idempotency-Key` không ghi sự kiện.
  - Payload `TRANSFER_COMPLETED`: `transactionId`, `fromAccountId`, `toAccountId`, `amount` (chuỗi đã chuẩn hóa về dạng `numeric(18,2)`, ví dụ `"1000.50"`, kể cả khi client gửi `"0001000.5"`). Worker đọc thêm từ `transactions`, `ledger_entries` khi cần.
  - **Payload không có mốc thời gian.** Worker và luật bất thường (F6) lấy `transactions.created_at` theo `transactionId` và so sánh ngay trong SQL, không đưa qua `Date` của JS: `created_at` lưu micro giây, `Date` chỉ giữ mili giây, nên khoảng `(t - 10 phút, t]` tính bằng mốc đã cắt sẽ bỏ sót chính giao dịch đó.
  - `payload` không có khóa ngoại tới `transactions` để bảng dùng chung cho nhiều loại sự kiện. Dọn dữ liệu test phải xóa sự kiện theo `payload->>'transactionId'`.
  - `banking_app` có `SELECT`, `INSERT`, `UPDATE` (worker cập nhật trạng thái), chưa có `DELETE`. Dọn sự kiện đã xử lý làm sau.
  - Partial index `idx_outbox_events_pending (available_at) WHERE status = 'pending'` cho câu poll của worker. `last_error` lưu lỗi gần nhất của handler.
  - Thêm loại sự kiện mới không cần migration (cột varchar), đặt trong enum `OutboxEventType` và kiểu payload trong `OutboxPayloads` của `outbox-event.entity.ts`.
- **Worker xử lý outbox (TV3, F5):** process riêng `node dist/worker.js` (`npm run start:worker` khi dev), code ở `backend/src/worker/`. Kết nối DB bằng `bank_app`.
  - **Mỗi sự kiện một transaction:** lấy một sự kiện `pending` đã đến hạn (`available_at <= now()`) bằng `FOR UPDATE SKIP LOCKED`, chạy handler với cùng `manager`, đánh dấu `done`, commit. Dữ liệu handler ghi (ví dụ `fraud_flags`) và trạng thái `done` commit cùng nhau. Nhiều worker chạy song song không lấy trùng sự kiện.
  - **Handler lỗi:** transaction rollback, kể cả dữ liệu handler đã ghi. Một transaction khác tăng `attempts`, ghi `last_error` (tối đa 1.000 ký tự), lùi `available_at` thêm `min(base · 2^(n − 1), max)` với `n` là số lần đã lỗi (5 giây, 10 giây, 20 giây...). Lần lỗi thứ `OUTBOX_MAX_ATTEMPTS` thì chuyển `failed`, có `processed_at`, worker không lấy lại nữa.
  - Mặc định: poll mỗi 2 giây, tối đa 20 sự kiện mỗi lần, 5 lần thử, backoff 5 giây gấp đôi tới tối đa 10 phút. Đổi bằng các biến `OUTBOX_*` trong `.env.example`.
  - **Chỉ lấy loại sự kiện đã đăng ký handler.** Loại chưa có handler giữ nguyên `pending`, không bị đánh dấu `failed`. Hiện có một handler: `TRANSFER_COMPLETED` của F6 (`FraudWorkerModule`), xem mục "Luật bất thường" bên dưới.
  - **Quy ước cho handler:**
    1. Idempotent: một sự kiện có thể chạy lại, ví dụ khi người vận hành đặt sự kiện `failed` về `pending`, hoặc handler có việc nằm ngoài DB (gửi email) không rollback được khi worker chết giữa chừng. Ghi bằng `INSERT ... ON CONFLICT DO NOTHING` (`.orIgnore()`), có ràng buộc unique tương ứng.
    2. Không bắt lỗi rồi thử lại trong transaction: sau một lỗi cả transaction bị hủy. Cứ ném lỗi ra, worker sẽ thử lại.
    3. So sánh thời gian trong SQL theo `transactions.created_at`, không qua `Date` của JS (xem "Payload không có mốc thời gian" ở trên).
    4. Đăng ký trong `onModuleInit` qua `OutboxHandlerRegistry.register(eventType, handler)`, module handler thêm vào `imports` của `WorkerModule`.
  - **Tắt an toàn:** `SIGTERM` (`docker stop`) hoặc `SIGINT`(`Ctrl C`) thì ngừng lấy sự kiện mới, chờ sự kiện đang xử lý xong, đóng kết nối rồi thoát. Tín hiệu lần hai thì thoát ngay; transaction dở bị rollback, sự kiện vẫn `pending`.
  - **Rủi ro đã biết:** `attempts` chỉ tăng khi handler ném lỗi. Một sự kiện làm worker chết hẳn (hết bộ nhớ, bị kill giữa handler) sẽ được lấy lại mãi mà không bao giờ thành `failed`. Thấy worker khởi động lại liên tục thì tìm sự kiện `pending` cũ nhất và đánh dấu `failed` bằng tay.
  - **Xử lý lại sự kiện `failed`:** đọc `last_error`, sửa nguyên nhân, rồi `UPDATE outbox_events SET status = 'pending', attempts = 0, available_at = now(), processed_at = NULL WHERE id = ...`.
- **Luật bất thường (TV3, F6):** handler `TRANSFER_COMPLETED` của worker, code ở `backend/src/fraud/`. Spec chi tiết, đặc trưng và ngưỡng ở [phase2/ai.md](phase2/ai.md) mục 2, 4, 5.
  - **Luồng:** `FraudFeaturesService` tính đặc trưng bằng một câu SQL, `evaluateFraudRules` chấm 4 luật, `FraudScorer` hỏi dịch vụ chấm điểm nếu có, rồi ghi `fraud_flags` cho mỗi luật trúng. Tất cả chạy trong transaction của worker, nên cảnh báo và trạng thái `done` của sự kiện commit cùng nhau. Chỉ gắn cờ, không chặn hay hoàn tác giao dịch.
  - **Bảng `fraud_flags`:** `UNIQUE (transaction_id, rule_code)`, ghi bằng `ON CONFLICT DO NOTHING`, nên xử lý lại sự kiện không tạo cảnh báo trùng. CHECK `rule_code` gồm `LARGE_AMOUNT`, `HIGH_VELOCITY`, `NEW_PAYEE_LARGE`, `DRAIN_ACCOUNT` và `ML_ANOMALY` (có sẵn cho dịch vụ chấm điểm). `score` từ 0 đến 100. CHECK `chk_fraud_flags_review`: `open` thì chưa có `reviewed_by`, `reviewed_at`; `confirmed`, `dismissed` thì bắt buộc có. Index `(status, created_at)` cho API của operator.
  - **Quyền:** `banking_app` có `SELECT`, `INSERT`, và `UPDATE` **chỉ trên** `status`, `reviewed_by`, `reviewed_at`, `note`. Lộ credential của app cũng không sửa được luật, điểm hay giao dịch của một cảnh báo. Không có `DELETE`.
  - **Điểm:** `LARGE_AMOUNT` 60, `HIGH_VELOCITY` 50, `NEW_PAYEE_LARGE` 70, `DRAIN_ACCOUNT` 80, `ML_ANOMALY` = `round(score × 100)` của dịch vụ. Ngưỡng đọc từ các biến `FRAUD_*` trong `.env.example`.
  - **Không tìm thấy chuyển khoản `completed`** theo `transactionId` của sự kiện thì handler ném lỗi: worker thử lại rồi đánh dấu `failed`, giữ `last_error` để kiểm tra.
  - **Dịch vụ chấm điểm:** `FraudScorer` không bao giờ ném lỗi: dịch vụ lỗi thì trả null, handler chỉ dùng luật, sự kiện vẫn `done` và không được model chấm lại.
    - `SCORING_URL` để trống thì không gọi dịch vụ, worker cảnh báo một lần lúc khởi động. URL sai thì worker không khởi động.
    - Có giá trị thì `HttpFraudScorer` gọi `POST <SCORING_URL>/score` với đúng 12 đặc trưng, timeout 300 ms, không thử lại.
    - Lỗi mạng, timeout, mã khác 2xx và response sai định dạng tính là dịch vụ lỗi, ghi log `scoring_unavailable`. `422` là lỗi phía worker (đặc trưng tính sai): ghi log `error`, không tính là dịch vụ lỗi.
    - Bộ ngắt mạch: lỗi liên tiếp 5 lần thì ngừng gọi 30 giây, mỗi lần mở chỉ một dòng log. Hết 30 giây thử một lần, thành công thì đóng. Trạng thái nằm trong bộ nhớ của worker.
    - Mỗi lần chấm thành công ghi log `transactionId`, `modelVersion`, `score`, latency.
  - **Xử lý cảnh báo (API operator):** `PATCH /api/operator/fraud-flags/:id` khóa dòng bằng `SELECT ... FOR UPDATE`, chỉ chuyển `open` sang `confirmed` hoặc `dismissed` (đã xử lý thì `409`), rồi `UPDATE` đúng 4 cột được cấp quyền, **không dùng `save()`** vì `banking_app` không có quyền `UPDATE` các cột khác. Audit log `fraud_flag_reviewed` ghi trong cùng transaction. Xem [api.md](api.md).
  - **Dọn dữ liệu test:** `fraud_flags` có khóa ngoại tới `transactions`. Test nào để worker chấm luật trên giao dịch của mình thì phải xóa `fraud_flags` (bằng owner) trước khi xóa giao dịch. E2e đặc trưng và handler dựng dữ liệu trong transaction rồi rollback nên không phải dọn; e2e API tạo giao dịch `failed` và cảnh báo bằng owner rồi xóa sau khi chạy.

- **Đối soát (TV1, F7):**
  - 3 kiểm tra:
    1. Mỗi tài khoản: `balance` = tổng credit trừ tổng debit = `balance_after` của dòng sổ cái mới nhất.
    2. Tổng số dư mọi tài khoản bằng 0.
    3. Giao dịch `completed` có đúng 1 debit ở tài khoản nguồn và 1 credit ở tài khoản đích, cùng số tiền. Giao dịch `failed`, `processing` không có dòng sổ cái nào. `processing` quá 15 phút là giao dịch treo.
  - Mỗi kiểm tra là một câu SQL, nên đọc trên một snapshot và không báo lệch giả khi đang có chuyển tiền. Cả lần chạy nằm trong một transaction `REPEATABLE READ`, `run_at` là thời điểm của snapshot đó. Không khóa bảng.
  - `pg_try_advisory_xact_lock` để hai lần đối soát không chạy cùng lúc.
  - `banking_app` chỉ có `SELECT`, `INSERT`: báo cáo là bằng chứng cho auditor, app không sửa được.
  - `details` giữ tối đa 100 tài khoản và 100 giao dịch lệch, các cột đếm luôn là số đầy đủ.
  - Worker chạy mỗi ngày lúc `RECONCILIATION_DAILY_AT_UTC` (mặc định 19:00 UTC), khởi động mà lần định kỳ gần nhất quá 24 giờ thì chạy bù. Chạy tay một lần: `node dist/reconciliation/run-reconciliation.js`, mã thoát 0 khi khớp, 2 khi lệch, 1 khi lỗi. Lịch chạy xem [sequence-doi-soat.md](sequence-doi-soat.md#lịch-chạy).
- **Giao dịch treo (TV1):** `StuckTransactionsService` lấy giao dịch `processing` quá 15 phút bằng `FOR UPDATE SKIP LOCKED`, mỗi lần tối đa 100.
  - Chưa có dòng sổ cái: chuyển `failed`, `failure_reason = 'PROCESSING_TIMEOUT'`. Idempotency-Key của giao dịch được gán response `422` để gửi lại có câu trả lời dứt khoát. Ghi audit log `transaction_timed_out`. Tất cả trong một transaction.
  - Đã có dòng sổ cái: giữ nguyên, log cảnh báo để kiểm tra tay. Đối soát cũng báo `ledger_on_not_completed`.
  - Worker chạy mỗi `STUCK_SCAN_INTERVAL_MS` (mặc định 5 phút) và ngay khi khởi động. Chạy tay một lần: `node dist/reconciliation/resolve-stuck-transactions.js`, mã thoát 0 khi xong, 2 khi còn giao dịch cần kiểm tra tay, 1 khi lỗi.
- **Thông báo (TV3, F13, [ADR 009](adr/009-thong-bao-realtime-sse-pg-notify.md)):**
  - **Ghi trong cùng DB transaction** với chuyển khoản hoặc nạp tiền, ngay trước commit, qua `NotificationsService` nhận `manager`: `notifyReceived()` chạy `INSERT notifications ... ON CONFLICT DO NOTHING RETURNING` cho người nhận rồi `SELECT pg_notify('notifications', ...)`; `publishBalance()` chỉ gửi NOTIFY. Hai hàm đã có, **chuyển khoản và nạp tiền chưa gọi** (PR 3 của F13). Rollback thì không có dòng thông báo và PostgreSQL không gửi NOTIFY. Giao dịch `failed` và gửi lại cùng `Idempotency-Key` không ghi gì.
  - Người nhận có một dòng `TRANSFER_RECEIVED` hoặc `DEPOSIT_RECEIVED`. Người gửi chỉ nhận NOTIFY `balance`, không có dòng trong bảng. Chuyển giữa hai tài khoản của cùng một user cũng không tạo dòng.
  - `UNIQUE (transaction_id, user_id, type)` để ghi lại không tạo thông báo trùng. Khóa ngoại tới `users`, `transactions`.
  - `data` (jsonb): `accountId`, `amount`, `balanceAfter`, `description`, và với chuyển khoản thêm `counterpartyName`, `counterpartyAccountNumber`. Tiền là chuỗi `numeric(18,2)`. Chỉ chứa số dư **của người nhận thông báo**, không bao giờ chứa số dư, email, SĐT của bên kia.
  - Index `(user_id, created_at DESC)` cho danh sách. Partial index `(user_id) WHERE read_at IS NULL` để đếm chưa đọc.
  - **Quyền:** `banking_app` có `SELECT`, `INSERT`, và `UPDATE` **chỉ trên** `read_at`. Lộ credential của app cũng không sửa được nội dung thông báo. Không có `DELETE`, dọn dòng cũ làm sau. Đánh dấu đã đọc dùng `UPDATE ... SET read_at = now() WHERE read_at IS NULL`, không dùng `save()`. Không ghi audit log.
  - **Kênh NOTIFY `notifications`:** payload là JSON `{ userId, event, data }`, dưới giới hạn 8000 byte của PostgreSQL. `LISTEN/NOTIFY` không cần `GRANT`. Backend giữ **một** kết nối `pg` riêng để `LISTEN` (`NotificationsListener`), ngoài pool của TypeORM, `application_name = banking-notifications:<pid>` để tìm trong `pg_stat_activity`. Mất kết nối thì thử lại có backoff (`NOTIFICATIONS_RECONNECT_*`), LISTEN lại được thì gửi `resync` tới mọi stream. Worker không mở kết nối này.
  - **Dọn dữ liệu test:** `notifications` có khóa ngoại tới `transactions` và `users`. Xóa `notifications` (bằng owner) trước khi xóa giao dịch hay user của test. E2e của F13 dựng thông báo trong transaction rồi rollback, hoặc tạo khách riêng rồi xóa trong `afterAll`.

## User database

| User | Dùng cho | Quyền |
|---|---|---|
| `bank` (`DB_USER`) | Migration, seed, dọn dữ liệu test, DBeaver/pgAdmin | Chủ schema |
| `bank_app` (`DB_APP_USER`) | Backend khi chạy | Role `banking_app`: đọc, thêm, sửa các bảng nghiệp vụ; với `ledger_entries` chỉ `SELECT`, `INSERT` |

- Tạo hoặc cập nhật `bank_app`: `npm run db:app-user`, chạy sau `migration:run`. Docker tự chạy bước này khi container khởi động.
- **Migration tạo bảng mới phải tự `GRANT` cho `banking_app`**, nếu không backend sẽ lỗi `permission denied`.
- Muốn sửa hoặc xóa sổ cái (dọn dữ liệu test, xử lý sự cố) phải dùng user thuộc role `ledger_maintainer` và bật `app.ledger_maintenance` trong transaction. Xem `backend/test/support/owner-data-source.ts`.
- **Bảo trì bắt buộc qua script để có vết audit** (F-threat-model risk 4): `npm run db:maintenance -- --scope ledger\|audit --file ops.sql --reason "..." --operator "..."`. Script mở transaction, bật chế độ bảo trì, chạy SQL của file rồi ghi 1 dòng audit (`ledger_maintenance_used` / `audit_maintenance_used`, metadata: operator, reason, file, `fileSha256` checksum nội dung SQL đã chạy — file sửa sau đó thì vết vẫn còn nói được đã chạy gì) — tất cả commit cùng nhau: SQL lỗi thì rollback cả log, log được ghi thì bắt buộc SQL đã chạy trong cùng transaction. Chạy bằng user owner (`bank`). Audit của đợt bảo trì thất bại không được ghi, trừ khi cần truy vết thì xem log stderr của script. File SQL **không được chứa lệnh điều khiển transaction** (`BEGIN`/`START TRANSACTION`/`COMMIT`/`END`/`ABORT`/`ROLLBACK`/`SAVEPOINT`/`RELEASE`/`PREPARE TRANSACTION`) — script từ chối chạy; PostgreSQL coi `END` = `COMMIT`, `ABORT` = `ROLLBACK` nên cả hai đều bị chặn, còn `CASE ... END` là biểu thức trong câu lệnh nên không bị chặn nhầm. COMMIT giữa file sẽ commit phần trước mà không có vết audit, phá bảo chứng một transaction.

## Phase 2 (dự kiến)

Người phụ trách được chỉnh khi làm và cập nhật mục này trong cùng PR. Yêu cầu chi tiết xem [phase2/spec.md](phase2/spec.md).

| Thay đổi | Nội dung | Phụ trách | Tuần |
|---|---|---|---|
| Enum `user_role` | **Xong tuần 7:** có `customer`, `operator`, `auditor`, `admin` | TV2 | 7 |
| Bảng `audit_logs` | **Xong tuần 7:** xem mục "Audit log chỉ thêm dòng" ở trên | TV2 | 7 |
| Bảng `login_attempts` | **Xong tuần 9:** thay cho thêm cột trên `users` — bảng riêng append-only bằng GRANT, xem mục "Khóa đăng nhập sai nhiều lần" ở trên | TV2 | 9 |
| `transactions` | **Xong tuần 7:** dùng trạng thái `failed` kèm `failure_reason`, không cần migration. Xem quy tắc "Giao dịch failed" ở trên | TV3 | 7 |
| Bảng `outbox_events` | **Xong tuần 8:** thêm cột `last_error`. Chuyển khoản ghi sự kiện, worker lấy và xử lý, xem mục "Outbox" và "Worker xử lý outbox" ở trên | TV3 | 8 |
| Bảng `fraud_flags` | **Xong tuần 8:** worker gắn cờ, operator xem và xử lý qua API, xem mục "Luật bất thường" ở trên | TV3 | 8 |
| Bảng `reconciliation_reports` | **Xong tuần 8:** xem mục "Đối soát" ở trên | TV1 | 8 |
| Bảng `notifications` | **Xong tuần 13:** migration `CreateNotifications`, API và stream. Chuyển khoản, nạp tiền ghi thông báo ở PR 3. Xem mục "Thông báo" ở trên | TV3 | 13 |

**Quy tắc cho migration Phase 2:**
- Bảng mới phải `GRANT` cho `banking_app`. Bảng chỉ thêm dòng (`audit_logs`) chỉ cấp `SELECT`, `INSERT`, kèm trigger chặn sửa, xóa.
- Log và sự kiện của một thao tác ghi trong cùng DB transaction với thao tác đó.
- Mỗi migration có `down` chạy được. Sau khi thêm migration, chạy `migration:generate --dryrun` phải báo không có thay đổi, tức là entity khớp với migration.

**Còn để sau:**
- Chặn việc đổi trạng thái giao dịch đã `completed`. Đối soát (F7) đã phát hiện được trường hợp này nhưng chưa chặn ở DB.
