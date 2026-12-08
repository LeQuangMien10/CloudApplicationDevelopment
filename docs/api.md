# API Phase 1

Prefix: `/api`. Contract đầy đủ xem trên Swagger: `http://localhost:3000/api/docs`.

| Method | Endpoint | Ai gọi | Mô tả | Phụ trách | Trạng thái |
|---|---|---|---|---|---|
| POST | `/api/auth/register` | Công khai | Đăng ký, tự tạo 1 tài khoản VND | TV2 | Xong |
| POST | `/api/auth/login` | Công khai | Đăng nhập, trả JWT | TV2 | Xong |
| GET | `/api/auth/me` | Đã đăng nhập | Thông tin user lấy từ JWT | TV2 | Xong |
| GET | `/api/accounts/me` | Customer | Tài khoản và số dư của tôi | TV3 | Xong |
| GET | `/api/accounts/lookup/:accountNumber` | Đã đăng nhập | Tra cứu tên chủ tài khoản trước khi chuyển khoản | TV4 | Xong |
| POST | `/api/transactions/transfer` | Customer | Chuyển khoản, bắt buộc header `Idempotency-Key` | TV3 | Xong |
| GET | `/api/transactions` | Customer | Lịch sử, `?page=&limit=&from=&to=&accountId=` | TV3 | Xong |
| GET | `/api/transactions/:id` | Customer | Chi tiết và trạng thái giao dịch | TV3 | Xong |
| GET | `/api/admin/users` | Admin | (Bonus) Danh sách user, `?page=&limit=` | TV2 | Xong |
| PATCH | `/api/admin/users/:id/status` | Admin | (Bonus) Khóa, mở user | TV2 | Xong |
| GET | `/api/health` | Công khai | Kiểm tra app và kết nối DB | TV5 | Xong |

Các API Phase 1 đã làm xong. Đăng xuất làm ở frontend: xóa token phía client.

## API Phase 2 (dự kiến)

Thiết kế dự kiến để các thành viên làm thống nhất. Người phụ trách được chỉnh khi làm, nhưng phải sửa bảng này và thêm ví dụ request, response trong cùng PR. Yêu cầu chi tiết từng mục (F1 đến F9) xem [phase2/spec.md](phase2/spec.md).

| Method | Endpoint | Ai gọi | Mô tả | Phụ trách | Tuần | Trạng thái |
|---|---|---|---|---|---|---|
| GET | `/api/audit-logs?actorId=&action=&from=&to=&requestId=&page=&limit=` | Auditor, Admin | Tra cứu audit log (F2) | TV2 | 7 | **Xong** |
| PATCH | `/api/operator/accounts/:id/status` | Operator, Admin | Khóa, mở tài khoản ngân hàng, body `{ status: "frozen" \| "active", reason }` (F3) | TV2 | 7 | **Xong** |
| GET | `/api/operator/accounts?accountNumber=` | Operator, Auditor, Admin | Tra cứu tài khoản theo số tài khoản, trả `id` để gọi API khóa/mở (Issue #11) | TV2 | 8 | **Xong** |
| POST | `/api/operator/accounts/:id/deposit` | Operator, Admin | Nạp tiền mô phỏng từ tài khoản quỹ vào tài khoản khách, bắt buộc header `Idempotency-Key` (UC1) | TV2 | 13 | **Xong** |
| GET | `/api/operator/fraud-flags?status=&sort=&page=&limit=` | Operator, Auditor, Admin | Danh sách cảnh báo bất thường (F6), `sort=score` xếp điểm cao trước | TV3 | 8 | **Xong** |
| GET | `/api/operator/fraud-flags/stats?days=` | Operator, Auditor, Admin | Số cảnh báo và precision thực tế theo từng luật (ai.md mục 10) | TV1 | 11 | **Xong** |
| PATCH | `/api/operator/fraud-flags/:id` | Operator, Admin | Xử lý cảnh báo, body `{ status: "confirmed" \| "dismissed", note }`, `note` bắt buộc khi dismissed (F6) | TV3 | 8 | **Xong** |
| GET | `/api/reconciliation/reports?status=&page=&limit=` | Auditor, Admin | Danh sách báo cáo đối soát (F7) | TV1 | 8 | **Xong** |
| GET | `/api/reconciliation/reports/:id` | Auditor, Admin | Chi tiết một báo cáo đối soát (F7) | TV1 | 8 | **Xong** |
| POST | `/api/reconciliation/run` | Admin | Chạy đối soát ngay, ghi audit log `reconciliation_run` (F7) | TV1 | 8 | **Xong** |

Thay đổi ở API cũ:
- **Xong (F4, TV3):** chuyển khoản lỗi nghiệp vụ được lưu thành giao dịch `failed` kèm `failureReason`. `GET /api/transactions` và `GET /api/transactions/:id` trả cả giao dịch này cho bên gửi. Chi tiết xem mục `POST /api/transactions/transfer` bên dưới.
- **Xong (F9, TV2):** đăng nhập giới hạn **5 lần/phút theo IP**, chuyển khoản **30 lần/phút theo user**, vượt thì `429 RATE_LIMITED` kèm `details.retryAfter` (giây). Sai mật khẩu đủ **5 lần trong 15 phút** thì tạm khóa đăng nhập: thử lại (kể cả đúng mật khẩu) trả `423 LOGIN_TEMPORARILY_LOCKED` cho đến khi lần sai cũ nhất rời khỏi cửa sổ 15 phút. Đăng nhập thành công đưa bộ đếm về 0. Chi tiết xem mục `POST /api/auth/login`.
- **Chỉnh lại cho khớp code (PR #35):** staff (operator, auditor, admin) **không xem được giao dịch của khách** qua API khách — `GET /api/transactions` và `GET /api/transactions/:id` tra cứu theo tài khoản sở hữu, staff không sở hữu tài khoản nào nên nhận `404 ACCOUNT_NOT_FOUND` / `404 TRANSACTION_NOT_FOUND` (admin chỉ thấy giao dịch của tài khoản quỹ mình sở hữu). Khi cần điều tra, staff dùng `audit-logs`, `operator/fraud-flags`, `reconciliation`. api.md trước đây ghi "Operator, Auditor xem được giao dịch của mọi tài khoản" nhưng tính năng này chưa từng được implement (hành vi từ Phase 1) — quyết định giữ code, sửa docs khớp; nếu sau này cần staff view thì làm như tính năng mới có spec riêng. Ma trận đầy đủ: [ma-tran-endpoint-vai-tro.md](ma-tran-endpoint-vai-tro.md).

## API thông báo (F13)

Thông báo realtime khi có tiền vào và hộp thông báo. Thiết kế: [ADR 009](adr/009-thong-bao-realtime-sse-pg-notify.md). Mọi endpoint chỉ cần đăng nhập (`JwtAuthGuard`), mỗi user chỉ thấy thông báo của mình. Staff không có tài khoản nên luôn nhận danh sách rỗng.

| Method | Endpoint | Ai gọi | Mô tả | Phụ trách | Trạng thái |
|---|---|---|---|---|---|
| GET | `/api/notifications?page=&limit=&unreadOnly=` | Đã đăng nhập | Hộp thông báo, mới nhất trước, kèm `unreadCount` | TV3 | **Xong** |
| PATCH | `/api/notifications/:id/read` | Đã đăng nhập | Đánh dấu một thông báo đã đọc | TV3 | **Xong** |
| POST | `/api/notifications/read-all` | Đã đăng nhập | Đánh dấu tất cả đã đọc | TV3 | **Xong** |
| GET | `/api/notifications/stream` | Đã đăng nhập | Server-Sent Events: thông báo mới, số dư mới | TV3 | **Xong** |

Thay đổi ở API cũ, không đổi request hay response. **Chưa làm**, thuộc PR 3 của F13 ([phase3/task.md](phase3/task.md)); đến lúc đó chưa có ai tạo thông báo, stream chỉ gửi heartbeat:
- `POST /api/transactions/transfer` thành công: tạo thông báo `TRANSFER_RECEIVED` cho người nhận, gửi sự kiện `balance` cho cả hai bên. Gửi lại cùng `Idempotency-Key` và giao dịch `failed` thì không tạo, không gửi gì.
- `POST /api/operator/accounts/:id/deposit` thành công: tạo thông báo `DEPOSIT_RECEIVED` và gửi sự kiện `balance` cho chủ tài khoản được nạp.

## Xác thực

- Đăng nhập xong, gửi token ở mọi request cần đăng nhập: `Authorization: Bearer <accessToken>`
- Token hết hạn sau 15 phút (`JWT_EXPIRES_IN`), hết hạn thì đăng nhập lại.
- Mỗi request đều kiểm tra trạng thái user trong DB: user bị khóa thì token đã cấp trước đó cũng bị từ chối ngay (`401 USER_LOCKED`).
- Vai trò (F1 Phase 2): `customer`, `operator`, `auditor`, `admin`. Role được đọc từ DB ở mỗi request, không lấy từ token, nên đổi role có hiệu lực ngay. Chỉ seed tạo operator/auditor, không ai tự đăng ký được.

**Cho backend, cách bảo vệ một endpoint:**

```ts
@UseGuards(JwtAuthGuard)                 // bắt buộc đăng nhập
@Get('me')
getMine(@CurrentUser() user: RequestUser) { // user.id, user.role
  ...
}

@UseGuards(JwtAuthGuard, RolesGuard)     // JwtAuthGuard phải đứng trước
@Roles(UserRole.ADMIN)                   // chỉ admin
```

Import từ `src/auth/`: `jwt-auth.guard.js`, `roles.guard.js`, `roles.decorator.js`, `current-user.decorator.js`.

**Ghi audit log trong module của bạn (F2):** import `AuditModule` rồi gọi `AuditService`:

```ts
// Thao tác có thay đổi dữ liệu: ghi TRONG cùng DB transaction — rollback thì log cũng rollback
await this.dataSource.transaction(async (manager) => {
  // ... cập nhật dữ liệu qua manager ...
  await this.auditService.log(manager, {
    actorId: actor.id, actorRole: actor.role,
    action: AuditAction.ACCOUNT_FROZEN,
    targetType: 'account', targetId: accountId,
    metadata: { reason },   // KHÔNG chứa mật khẩu, token
  });
});

// Không có transaction bao ngoài (vd. đăng nhập thất bại): lỗi ghi log không làm hỏng nghiệp vụ
await this.auditService.logStandalone({ action: AuditAction.AUTH_LOGIN_FAILED, ... });
```

`requestId` và `ip` được `AuditService` tự lấy từ request context (AsyncLocalStorage do `RequestIdMiddleware` gắn), không cần truyền tham số. Thêm action mới trong enum `AuditAction` của `src/audit/entities/audit-log.entity.ts`.

Danh sách action hiện có: `auth_register`, `auth_otp_requested`, `auth_otp_failed`, `auth_otp_verified` (F11), `auth_login_success`, `auth_login_failed`, `auth_login_locked` (F9), `user_locked`, `user_unlocked`, `account_frozen` (F3), `account_unfrozen` (F3), `transfer_completed`, `transfer_failed` (F4), `reconciliation_run` (F7), `transaction_timed_out` (job quét giao dịch treo, `actorRole` là `system`). Nhật bổ sung `fraud_flag_reviewed` (F6).

**Đăng ký và đăng nhập bằng SĐT (F11, TV2):** khách đăng ký bằng số điện thoại qua 2 bước — xin mã OTP qua SMS (`POST /api/auth/otp/request`), rồi đăng ký kèm mã (`POST /api/auth/register`). Email khách trở thành thông tin hồ sơ tùy chọn. Kênh SMS qua interface `SmsSender` (`src/common/sms/`), dev in ra console; `OTP_SANDBOX=true` trả mã trong response để test — chỉ hợp lệ khi `SMS_PROVIDER=console` (đặt khác thì fail-fast lúc khởi động).

## Request và response

**`POST /api/auth/otp/request`** → `200` (F11, công khai)

```json
// request
{ "phone": "0901234567" }
// response (OTP_SANDBOX=true)
{ "expiresIn": 300, "debugCode": "123456" }
// response (môi trường thật — không bao giờ trả mã)
{ "expiresIn": 300 }
```

Mã OTP 6 số, gửi qua SMS, hạn 5 phút, dùng một lần, sai 5 lần thì vô hiệu (`423`). Xin lại mã phải cách 60 giây theo SĐT và bị giới hạn theo IP (`429`, `RATE_LIMIT_OTP_PER_MIN`, mặc định 5 lần/phút). SĐT đã đăng ký → `409 PHONE_ALREADY_EXISTS`. Tin nhắn SMS dạng `Ma OTP: 123456, hieu luc 5 phut`.

**`POST /api/auth/register`** → `201` (F11: đổi contract — bắt buộc `phone` + `otpCode`, `email` tùy chọn)

```json
// request
{ "fullName": "Nguyễn Văn An", "phone": "0901234567", "otpCode": "123456", "email": "an@example.com", "password": "Password@123" }
// response
{ "id": "<uuid>", "fullName": "Nguyễn Văn An", "phone": "84901234567", "email": "an@example.com", "accountNumber": "123456789012" }
```

SĐT chấp nhận dạng `0901...`, `+84901...` hoặc `84901...`, hệ thống chuẩn hóa về E.164 không dấu (11 chữ số, ví dụ `84901234567`). Email không gửi thì response trả `"email": null`; có gửi thì chuyển về chữ thường, chỉ lưu hồ sơ (không dùng đăng nhập — đường đăng nhập bằng SĐT làm ở F12). Mật khẩu ít nhất 8 ký tự, có cả chữ và số. Tạo user + tài khoản VND số dư 0 trong cùng DB transaction với việc đánh dấu mã OTP đã dùng.

**`POST /api/auth/login`** → `200` (F12: đổi DTO — `identifier` là email **hoặc** SĐT)

```json
// request — staff đăng nhập bằng email như cũ; khách dùng SĐT dạng 0901.../84901...
{ "identifier": "an@example.com", "password": "Password@123" }
// response
{ "accessToken": "<jwt>", "expiresIn": 900 }
```

Chứa `@` → tra cứu theo email (chữ thường); không → chuẩn hóa SĐT về E.164 rồi tra cứu theo `phone`. Không dùng OTP lúc đăng nhập. Khóa đăng nhập sai của F9 đếm theo **tài khoản**: sai qua email hay qua SĐT của cùng một khách đều cộng vào một bộ đếm, và `0901234567`, `+84901234567` là cùng một SĐT, nên đổi định dạng hay đổi sang email đều không né được khóa. Identifier không khớp tài khoản nào thì đếm theo identifier đã chuẩn hóa.

Rate limit và khóa đăng nhập (F9, F12):

| Ngưỡng | Giá trị mặc định | Đếm theo | Đổi bằng env |
|---|---|---|---|
| Đăng nhập | 5 lần/phút | IP | `RATE_LIMIT_LOGIN_PER_MIN` |
| Chuyển khoản | 30 lần/phút | user | `RATE_LIMIT_TRANSFER_PER_MIN` |
| Xin mã OTP | 5 lần/phút | IP | `RATE_LIMIT_OTP_PER_MIN` |
| Đăng ký (F11) | 5 lần/phút | IP (bucket riêng của register, cùng env với xin mã) | `RATE_LIMIT_OTP_PER_MIN` |
| Khóa đăng nhập | sai 5 lần trong 15 phút | tài khoản: SĐT E.164 của user, không có SĐT thì email. Identifier không khớp tài khoản nào thì theo identifier đã chuẩn hóa (F12) | hằng số trong `login-attempts.service.ts` |

- Vượt ngưỡng rate limit → `429 RATE_LIMITED`, kèm `details.retryAfter` (giây):
  `{"code":"RATE_LIMITED","message":"Quá nhiều yêu cầu, thử lại sau","requestId":"...","details":{"retryAfter":57}}`
- Sai mật khẩu đủ 5 lần trong 15 phút → các lần thử sau (kể cả đúng mật khẩu) trả `423 LOGIN_TEMPORARILY_LOCKED` cho đến khi lần sai cũ nhất rời khỏi cửa sổ:
  `{"code":"LOGIN_TEMPORARILY_LOCKED","message":"Đăng nhập tạm khóa do sai mật khẩu nhiều lần, thử lại sau","requestId":"...","details":{"retryAfter":842}}`
- Khi cả hai cùng chạm ngưỡng, **429 theo IP thắng** trong suốt thời gian IP còn bị chặn (mặc định ~60 giây kể từ request thứ 6): request không chạm đến phần kiểm tra khóa đăng nhập. Muốn quan sát `423`, chờ hết block, đổi IP, hoặc tăng `RATE_LIMIT_LOGIN_PER_MIN` (cách các test e2e của F9 dùng).
- Mỗi lần thử đăng nhập được ghi vào bảng `login_attempts`; thành công giữa chừng đưa bộ đếm về 0 mà không cần xóa dòng cũ. Mọi lần bị khóa ghi audit log `auth_login_locked`. Mọi lần sai/thành công ghi `auth_login_failed`/`auth_login_success` như cũ.

**`GET /api/auth/me`** → `200`

```json
{ "id": "<uuid>", "email": "an@example.com", "phone": "84901234567", "fullName": "Nguyễn Văn An", "role": "customer" }
```

F11/F12: `email` là `null` với khách đăng ký không nhập email; `phone` là `null` với staff và khách chỉ có email.

**`POST /api/operator/accounts/:id/deposit`** → `201` — Operator, Admin (UC1: nạp tiền mô phỏng)

```json
// header bắt buộc
Idempotency-Key: <chuỗi ≤64 ký tự>
// request — :id là id tài khoản khách (lấy từ API tra cứu)
{ "amount": "500000.00", "content": "Nạp tiền mô phỏng" }
// response
{ "transactionId": "<uuid>", "accountNumber": "100000000001", "amount": "500000.00", "balance": "10500000.00" }
```

Ghi 1 giao dịch `deposit` + 2 bút toán từ tài khoản quỹ `000000000000` (được phép âm) trong cùng DB transaction với audit log `deposit_completed`. `amount` là chuỗi số dương, tối đa 2 chữ số thập phân, tối đa **1.000.000.000đ mỗi lần** (hạn mức mỗi giao dịch, chung với chuyển khoản), vượt thì `400 AMOUNT_LIMIT_EXCEEDED`; `content` tùy chọn ≤140 ký tự, lưu vào `description`. Chỉ tài khoản đích `active` mới nạp được; không nạp vào chính quỹ. Gửi lại cùng key cùng nội dung trả đúng response cũ; khác nội dung → `409 IDEMPOTENCY_CONFLICT`. Xem [frs UC1](frs/README.md).

**`GET /api/accounts/lookup/100000000002`** → `200`. Màn hình chuyển khoản dùng để hiện tên người nhận. Chỉ trả 3 trường dưới đây, không trả số dư hay email. Số tài khoản không đủ 12 chữ số trả `400 VALIDATION_ERROR`. Không tồn tại hoặc là tài khoản hệ thống `000000000000` thì trả `404 TARGET_ACCOUNT_NOT_FOUND`.

```json
{ "accountNumber": "100000000002", "accountHolderName": "TRẦN THỊ BÌNH", "status": "active" }
```

**`GET /api/admin/users?page=1&limit=20`** → `200`. `page` từ 1, `limit` từ 1 đến 100.

```json
{ "items": [ { "id": "<uuid>", "fullName": "...", "email": "...", "role": "customer", "status": "active", "createdAt": "...", "updatedAt": "..." } ],
  "total": 4, "page": 1, "limit": 20 }
```

**`PATCH /api/admin/users/:id/status`** → `200`

```json
// request
{ "status": "locked" }        // hoặc "active"
// response
{ "id": "<uuid>", "fullName": "...", "email": "...", "role": "customer", "status": "locked" }
```

**`GET /api/audit-logs?actorId=&action=&from=&to=&requestId=&page=&limit=`** → `200` (F2). Chỉ auditor và admin. `from`, `to` dạng ISO 8601; `limit` tối đa 100; bỏ trống bộ lọc nào thì không lọc theo đó. Mới nhất trước.

```json
{ "items": [ {
    "id": "<uuid>",
    "actorId": "<uuid>",            // null nếu hành động trước khi xác thực (sai email khi đăng nhập)
    "actorRole": "admin",
    "action": "user_locked",
    "targetType": "user",
    "targetId": "<uuid>",
    "requestId": "test-req-1",
    "ip": "127.0.0.1",
    "metadata": { "newStatus": "locked" },
    "createdAt": "2026-11-09T10:00:00.000Z"
  } ],
  "total": 12, "page": 1, "limit": 20 }
```

**`POST /api/reconciliation/run`** → `201` (F7). Chỉ admin. Chạy đối soát ngay và trả báo cáo vừa lưu. Kết quả lệch vẫn là `201`, xem `status`. Đang có lần đối soát khác chạy thì `409 RECONCILIATION_IN_PROGRESS`. Cách kiểm tra và các tình huống lệch xem [sequence-doi-soat.md](sequence-doi-soat.md).

```json
{
  "id": "<uuid>",
  "trigger": "manual",                // "scheduled" khi chạy định kỳ
  "triggeredBy": "<uuid admin>",      // null khi chạy định kỳ
  "status": "mismatch",               // "ok" khi cả 3 kiểm tra đạt
  "accountsChecked": 17,
  "mismatchedAccounts": 1,
  "totalBalance": "1.00",             // đúng thì là "0.00"
  "transactionsChecked": 52,
  "invalidTransactions": 0,
  "details": {
    "accountMismatches": [ { "accountId": "<uuid>", "accountNumber": "100000000001",
                             "balance": "9999001.00", "ledgerBalance": "9999000.00", "lastBalanceAfter": "9999000.00" } ],
    "transactionMismatches": [],     // mỗi mục: transactionId, type, status, amount, entryCount, problem
    "truncated": false                // true khi quá 100 mục, các cột đếm vẫn là số đầy đủ
  },
  "durationMs": 21,
  "runAt": "2026-11-21T12:00:00.000Z" // thời điểm snapshot dữ liệu được đối soát
}
```

`problem` của giao dịch: `ledger_missing_or_unbalanced` (completed nhưng sổ cái thiếu hoặc lệch), `ledger_on_not_completed` (failed, processing mà có sổ cái), `stuck_processing` (processing quá 15 phút).

**`GET /api/reconciliation/reports?status=&page=&limit=`** → `200` (F7). Auditor và admin. `status` là `ok` hoặc `mismatch`, `limit` tối đa 100, mới nhất trước. Trả `{ items, total, page, limit }`, mỗi item cùng dạng như trên. **`GET /api/reconciliation/reports/:id`** trả một báo cáo, không có thì `404 RECONCILIATION_REPORT_NOT_FOUND`.

**`GET /api/accounts/me`** → `200`. Lấy `id` ở đây để làm `fromAccountId` khi chuyển khoản.

```json
[ { "id": "<uuid>", "accountNumber": "100000000001", "balance": "10000000.00", "currency": "VND", "status": "active" } ]
```

**`GET /api/operator/accounts?accountNumber=100000000001`** → `200` (Issue #11). Dành cho staff, dùng ở màn hình Operator để lấy `id` rồi gọi API khóa/mở phía trên. `accountNumber` phải gồm đúng 12 chữ số (`400 VALIDATION_ERROR`), không tồn tại thì `404 ACCOUNT_NOT_FOUND`. Tài khoản quỹ vẫn trả về kèm `isSystem: true` (tra cứu của khách hàng `GET /api/accounts/lookup/:accountNumber` thì trả 404 với tài khoản quỹ). **Auditor không nhận `balance`, `currency`** (ma trận phân quyền không giao auditor xem số dư).

```json
{ "id": "<uuid>", "accountNumber": "100000000001", "fullName": "Nguyễn Văn An", "status": "active", "isSystem": false, "balance": "10000000.00", "currency": "VND" }
```

**`PATCH /api/operator/accounts/:id/status`** → `200` (F3). Operator khóa tài khoản khi nghi ngờ gian lận: user vẫn đăng nhập và xem số dư, nhưng tài khoản không chuyển đi và không nhận tiền được (`422 SENDER/TARGET_ACCOUNT_NOT_ACTIVE`). `reason` bắt buộc khi `status = "frozen"`. Tài khoản quỹ `000000000000` không đổi được; tài khoản đã `closed` là trạng thái cuối (`422 ACCOUNT_CLOSED`). Gọi đúng trạng thái hiện có vẫn `200`, không ghi log trùng.

```json
// request
{ "status": "frozen", "reason": "Nghi ngờ gian lận, chờ điều tra" }
// response
{ "id": "<uuid>", "accountNumber": "100000000001", "status": "frozen", "updatedAt": "..." }
```

**`GET /api/operator/fraud-flags?status=&sort=&page=&limit=`** → `200` (F6). Operator, auditor, admin; customer nhận `403`. Cảnh báo do worker gắn cờ, mỗi luật trúng một mục. `status` là `open`, `confirmed` hoặc `dismissed`, bỏ trống thì lấy mọi trạng thái. `limit` mặc định 20, tối đa 100. `sort` là `newest` (mặc định, mới nhất trước) hoặc `score` (điểm cao trước, cùng điểm thì mới nhất trước), dùng `?status=open&sort=score` làm hàng đợi xử lý của Operator. Giá trị khác thì `400 VALIDATION_ERROR`. Không trả số dư, email, tên chủ tài khoản. `transaction.from.id`, `transaction.to.id` dùng để gọi API khóa tài khoản phía trên.

```json
{ "items": [ {
    "id": "<uuid>",
    "ruleCode": "NEW_PAYEE_LARGE",      // LARGE_AMOUNT, HIGH_VELOCITY, NEW_PAYEE_LARGE, DRAIN_ACCOUNT, ML_ANOMALY
    "score": 70,                        // 0 đến 100
    "status": "open",
    "createdAt": "2026-12-05T10:00:01.000Z",
    "transaction": {
      "id": "<uuid>",
      "amount": "25000000.00",
      "createdAt": "2026-12-05T10:00:00.000Z",
      "from": { "id": "<uuid>", "accountNumber": "100000000001" },
      "to":   { "id": "<uuid>", "accountNumber": "100000000002" }
    },
    "reviewedBy": null,                 // { "id": "<uuid>", "fullName": "..." } khi đã xử lý
    "reviewedAt": null,
    "note": null
  } ],
  "total": 3, "page": 1, "limit": 20 }
```

Điểm theo luật: `LARGE_AMOUNT` 60, `HIGH_VELOCITY` 50, `NEW_PAYEE_LARGE` 70, `DRAIN_ACCOUNT` 80, `ML_ANOMALY` theo dịch vụ chấm điểm (chưa bật). Điều kiện của từng luật xem [phase2/ai.md](phase2/ai.md) mục 5.

**`GET /api/operator/fraud-flags/stats?days=`** → `200` (ai.md mục 10). Operator, auditor, admin; customer nhận `403`. Đếm cảnh báo tạo trong `days` ngày gần nhất (mặc định 30, từ 1 đến 365, sai thì `400 VALIDATION_ERROR`), theo từng luật và tổng. `precision = confirmed / (confirmed + dismissed)`, là precision thực tế lấy từ kết quả Operator xử lý; chưa xử lý cảnh báo nào thì `null`. `rules` luôn đủ 5 mã luật theo thứ tự cố định, luật chưa có cảnh báo thì đếm 0. Một giao dịch trúng hai luật được đếm ở cả hai.

```json
{
  "days": 30,
  "since": "2026-11-07T12:00:00.000Z",
  "overall": { "total": 12, "open": 4, "confirmed": 3, "dismissed": 5, "precision": 0.375 },
  "rules": [
    { "ruleCode": "LARGE_AMOUNT", "total": 3, "open": 1, "confirmed": 1, "dismissed": 1, "precision": 0.5 },
    { "ruleCode": "HIGH_VELOCITY", "total": 5, "open": 1, "confirmed": 0, "dismissed": 4, "precision": 0 },
    { "ruleCode": "NEW_PAYEE_LARGE", "total": 0, "open": 0, "confirmed": 0, "dismissed": 0, "precision": null },
    { "ruleCode": "DRAIN_ACCOUNT", "total": 2, "open": 1, "confirmed": 1, "dismissed": 0, "precision": 1 },
    { "ruleCode": "ML_ANOMALY", "total": 2, "open": 1, "confirmed": 1, "dismissed": 0, "precision": 1 }
  ]
}
```

**`PATCH /api/operator/fraud-flags/:id`** → `200` (F6). Operator, admin; auditor nhận `403`. Chỉ chuyển cảnh báo `open` sang `confirmed` hoặc `dismissed`, một lần duy nhất. `note` **bắt buộc khi `dismissed`**, không bắt buộc khi `confirmed`, tối đa 500 ký tự tính sau khi bỏ khoảng trắng hai đầu. `note` rỗng, chỉ có khoảng trắng hoặc `null` coi như không gửi: khi `confirmed` thì lưu `null` (form để trống ô ghi chú vẫn xác nhận được), khi `dismissed` thì `400` với lỗi "note bắt buộc khi bỏ qua cảnh báo". Mỗi lỗi của `note` chỉ trả một câu trong `details`. Ghi audit log `fraud_flag_reviewed`. Trả cảnh báo sau khi xử lý, cùng dạng một mục của danh sách. Không có thì `404 FRAUD_FLAG_NOT_FOUND`; cảnh báo không còn `open` (kể cả khi operator khác vừa xử lý trước) thì `409 FRAUD_FLAG_ALREADY_REVIEWED`, `details.status` là trạng thái hiện tại. Xử lý cảnh báo không khóa tài khoản; muốn khóa thì gọi `PATCH /api/operator/accounts/:id/status`.

```json
// request
{ "status": "dismissed", "note": "Đã gọi xác minh, khách chuyển tiền mua nhà" }
// response
{ "id": "<uuid>", "ruleCode": "NEW_PAYEE_LARGE", "score": 70, "status": "dismissed", "createdAt": "...",
  "transaction": { "id": "<uuid>", "amount": "25000000.00", "createdAt": "...",
                   "from": { "id": "<uuid>", "accountNumber": "100000000001" },
                   "to":   { "id": "<uuid>", "accountNumber": "100000000002" } },
  "reviewedBy": { "id": "<uuid>", "fullName": "Nhân viên vận hành" }, "reviewedAt": "...",
  "note": "Đã gọi xác minh, khách chuyển tiền mua nhà" }
// 409
{ "code": "FRAUD_FLAG_ALREADY_REVIEWED", "message": "Cảnh báo đã được xử lý", "requestId": "...", "details": { "status": "confirmed" } }
```

**`POST /api/transactions/transfer`** → `201`

```
Authorization: Bearer <token>
Idempotency-Key: 6f1c2a7e-4b8d-4c55-9a51-0d6e2b7f3c11

{ "fromAccountId": "<uuid>", "toAccountNumber": "100000000002", "amount": "1500000.00", "description": "Trả tiền ăn trưa" }
```

```json
{ "message": "Giao dịch thành công",
  "transaction": { "id": "<uuid>", "amount": "1500000.00", "status": "completed", "description": "Trả tiền ăn trưa",
                   "createdAt": "...", "fromAccountNumber": "100000000001", "toAccountNumber": "100000000002" },
  "newBalance": "8500000.00" }
```

- Số tiền luôn gửi và nhận dạng **chuỗi**, tối đa 2 chữ số thập phân. Gửi dạng số sẽ bị `400 VALIDATION_ERROR`.
- Hạn mức mỗi giao dịch **1.000.000.000đ** (chung với nạp tiền). Vượt thì `400 AMOUNT_LIMIT_EXCEEDED` kèm `details.maxAmount`, không lưu giao dịch `failed`, nên gửi lại cùng key với số tiền đúng vẫn được.
- `description` không bắt buộc, tối đa 140 ký tự. Body có trường lạ (ví dụ `memo`) cũng bị `400`.
- Tài khoản quỹ `000000000000` không chuyển đi và không nhận tiền qua API này (issue #38). Quỹ là bên nhận thì trả `404 TARGET_ACCOUNT_NOT_FOUND`, quỹ là bên gửi (admin sở hữu quỹ theo seed) thì trả `404 SENDER_ACCOUNT_NOT_FOUND`, kể cả khi quỹ đang dương. Response giống hệt số tài khoản không tồn tại, khớp với `GET /api/accounts/lookup`. Tiền chỉ ra khỏi quỹ qua `POST /api/operator/accounts/:id/deposit`.
- `Idempotency-Key` sinh khi mở form, tối đa 64 ký tự. Gửi lại cùng key và cùng body thì nhận lại đúng response cũ, tiền không bị trừ lần hai. Sinh key mới sau khi chuyển thành công, hoặc khi người dùng sửa nội dung lệnh.

**Giao dịch thất bại (F4).** Lỗi `INSUFFICIENT_FUNDS`, `SENDER_ACCOUNT_NOT_ACTIVE`, `TARGET_ACCOUNT_NOT_ACTIVE` vẫn trả `422` như cũ, nhưng backend lưu thêm một giao dịch `failed`:
- Lưu trong transaction riêng sau khi rollback, không ghi sổ cái, số dư hai bên không đổi.
- `failureReason` là mã lỗi, `completedAt` là `null`. Ghi audit log `transfer_failed`; chuyển thành công ghi `transfer_completed`.
- `failureReason` là `PROCESSING_TIMEOUT` khi job quét giao dịch treo hủy giao dịch kẹt ở `processing` quá 15 phút mà chưa có sổ cái, tức chưa trừ tiền. Gửi lại cùng `Idempotency-Key` nhận `422 PROCESSING_TIMEOUT`.
- `Idempotency-Key` được lưu cùng response `422`. Gửi lại cùng key và cùng body thì nhận lại đúng lỗi đó, không sinh thêm giao dịch `failed`. Muốn thử lại (ví dụ sau khi nạp thêm tiền) thì dùng key mới.
- Không lưu khi lỗi validate (`400`), thiếu key, sai chủ tài khoản nguồn, đích không tồn tại hoặc một bên là tài khoản quỹ (`404`), `SAME_ACCOUNT`, `IDEMPOTENCY_CONFLICT` hoặc lỗi hệ thống (`500`).
- Lưu giao dịch `failed` bị lỗi thì chỉ ghi log server, client vẫn nhận lỗi `422` gốc.

**`GET /api/transactions?page=1&limit=10`** → `200`. `limit` mặc định 20, tối đa 100. Gồm cả tiền vào và tiền ra, mới nhất trước. Không truyền `accountId` thì lấy tài khoản đầu tiên của user. `from`, `to` dạng ngày `YYYY-MM-DD`.

```json
{ "transactions": [ { "id": "<uuid>", "type": "transfer", "status": "completed", "fromAccountId": "<uuid>", "toAccountId": "<uuid>",
                      "amount": "1500000.00", "description": "...", "failureReason": null, "initiatedBy": "<uuid>",
                      "createdAt": "...", "completedAt": "...",
                      "fromAccount": { "id": "<uuid>", "accountNumber": "100000000001", "user": { "id": "<uuid>", "fullName": "Nguyễn Văn An" } },
                      "toAccount": { "id": "<uuid>", "accountNumber": "100000000002", "user": { "id": "<uuid>", "fullName": "Trần Thị Bình" } } } ],
  "total": 2, "page": 1, "limit": 10 }
```

`fromAccount`, `toAccount` chỉ có số tài khoản và họ tên để hiển thị, không có số dư, email hay role của bên kia.

`fromAccountId` trùng `id` tài khoản của mình là tiền ra, ngược lại là tiền vào. `type` là `deposit` với tiền nạp từ tài khoản quỹ.

Giao dịch `failed` (F4) chỉ hiện trong lịch sử của **bên gửi**, bên nhận không thấy:

```json
{ "id": "<uuid>", "type": "transfer", "status": "failed", "fromAccountId": "<uuid>", "toAccountId": "<uuid>",
  "amount": "20000000.00", "description": "...", "failureReason": "INSUFFICIENT_FUNDS", "initiatedBy": "<uuid>",
  "createdAt": "...", "completedAt": null }
```

**`GET /api/transactions/:id`** → `200`, cùng dạng một phần tử trong `transactions` ở trên. Chỉ bên gửi và bên nhận xem được, người khác nhận `404 TRANSACTION_NOT_FOUND`. Giao dịch `failed` chỉ bên gửi xem được, bên nhận cũng nhận `404`.

**`GET /api/notifications?page=1&limit=20&unreadOnly=false`** → `200` (F13). `limit` mặc định 20, tối đa 50. `unreadOnly=true` chỉ lấy thông báo chưa đọc. `unreadCount` luôn là tổng số chưa đọc, không phụ thuộc trang và bộ lọc, để Navbar hiện badge chỉ bằng một lần gọi.

```json
{ "notifications": [
    { "id": "<uuid>", "type": "TRANSFER_RECEIVED", "transactionId": "<uuid>", "readAt": null, "createdAt": "...",
      "data": { "accountId": "<uuid>", "amount": "500000.00", "balanceAfter": "10500000.00", "description": "Trả tiền ăn trưa",
                "counterpartyName": "Nguyễn Văn An", "counterpartyAccountNumber": "100000000001" } },
    { "id": "<uuid>", "type": "DEPOSIT_RECEIVED", "transactionId": "<uuid>", "readAt": "...", "createdAt": "...",
      "data": { "accountId": "<uuid>", "amount": "2000000.00", "balanceAfter": "10000000.00", "description": "Nạp tiền mô phỏng" } } ],
  "total": 2, "unreadCount": 1, "page": 1, "limit": 20 }
```

- `data` chỉ có thông tin của tài khoản người nhận (`balanceAfter` là số dư **của mình** sau giao dịch) cùng số tài khoản và họ tên bên kia, giống lịch sử giao dịch. Không bao giờ có số dư, email hay SĐT của bên kia.
- `DEPOSIT_RECEIVED` không có `counterparty*`: tiền đến từ tài khoản quỹ, không lộ tên operator đã nạp.
- Tiền luôn là chuỗi `numeric(18,2)`.

**`PATCH /api/notifications/:id/read`** → `200` (F13). Không có body. Trả thông báo sau khi cập nhật, cùng dạng một phần tử ở trên. Thông báo đã đọc thì giữ nguyên `readAt` cũ, vẫn `200`. Thông báo không tồn tại hoặc của người khác thì `404 NOTIFICATION_NOT_FOUND`, thông báo của người khác không bị đánh dấu. `id` không phải uuid thì `400 BAD_REQUEST`. Không ghi audit log.

**`POST /api/notifications/read-all`** → `200` (F13). Không có body. Đánh dấu mọi thông báo chưa đọc của mình, không đụng thông báo của người khác. `updated` là số thông báo vừa chuyển sang đã đọc, không còn gì thì `0`. Không ghi audit log.

```json
{ "updated": 3 }
```

**`GET /api/notifications/stream`** → `200`, `Content-Type: text/event-stream` (F13). Gửi token bằng header `Authorization: Bearer` như mọi API khác. Frontend đọc bằng `fetch`, không dùng `EventSource` vì `EventSource` không gửi được header. Không truyền token qua query string.

```
event: notification
id: 1
data: { "id": "<uuid>", "type": "TRANSFER_RECEIVED", "transactionId": "<uuid>", "readAt": null, "createdAt": "...", "data": { ... } }

event: balance
id: 2
data: { "accountId": "<uuid>", "balance": "10500000.00", "transactionId": "<uuid>" }

event: resync
id: 3
data: {}

: ping
```

| Sự kiện | Ai nhận | Client làm gì |
|---|---|---|
| `notification` | Người nhận tiền | Hiện toast, thêm vào đầu hộp thông báo, tăng badge. Cùng dạng một phần tử của `GET /api/notifications` |
| `balance` | Người nhận, người gửi (để các tab khác cập nhật), chủ tài khoản được nạp | Cập nhật số dư của `accountId`, tải lại lịch sử |
| `resync` | Mọi stream đang mở, khi server vừa kết nối lại với DB | Tải lại số dư, lịch sử, hộp thông báo, vì có thể đã lỡ sự kiện |
| `: ping` | Mọi stream, mỗi 25 giây (`NOTIFICATIONS_HEARTBEAT_MS`) | Không làm gì. Giữ kết nối qua proxy |

- Dòng `id:` do Nest tự đánh số trong từng stream, client không cần dùng. `data` là JSON trên một dòng.
- Lỗi xảy ra trước khi stream bắt đầu trả JSON như request thường: thiếu hoặc sai token `401`, quá số stream `429`. Response thành công có header `X-Accel-Buffering: no` để nginx không buffer.
- **Không replay sự kiện cũ.** Mỗi lần mở hoặc mở lại stream, client tải lại `/api/accounts/me`, lịch sử và hộp thông báo.
- Server **đóng stream khi token hết hạn** (`exp`). Client kết nối lại bằng token hiện tại; token đã hết hạn thì nhận `401` như request thường.
- Mỗi user tối đa 5 stream cùng lúc (`NOTIFICATIONS_MAX_STREAMS_PER_USER`). Stream thứ 6 nhận `429 TOO_MANY_STREAMS`. Client kết nối lại với backoff, không thử lại liên tục.
- Các sự kiện `balance` đến theo đúng thứ tự commit. Sự kiện đến sau luôn mang số dư mới hơn.

**`GET /api/health`** → `200`. DB không phản hồi thì trả `503 DB_UNAVAILABLE`.

```json
{ "status": "ok", "db": "up", "time": "..." }
```

## Định dạng lỗi

```json
{ "code": "INSUFFICIENT_FUNDS", "message": "Số dư không đủ", "requestId": "5a52...", "details": null }
```

Mỗi response có header `X-Request-Id`. Client có thể tự gửi header này để dễ tra log.

| HTTP | Code | Khi nào |
|---|---|---|
| 400 | `VALIDATION_ERROR` | Dữ liệu sai định dạng, `details` liệt kê từng lỗi. Gồm cả `amount` vượt 16 chữ số phần nguyên (tối đa `9999999999999999.99`) và `Idempotency-Key` dài quá 64 ký tự |
| 400 | `IDEMPOTENCY_KEY_REQUIRED` | Chuyển tiền thiếu header `Idempotency-Key` (TV3) |
| 400 | `AMOUNT_LIMIT_EXCEEDED` | Chuyển khoản hoặc nạp tiền vượt hạn mức 1.000.000.000đ mỗi giao dịch, `details.maxAmount` là hạn mức |
| 400 | `OTP_INVALID` | Mã OTP sai, đã dùng hoặc hết hạn — một mã lỗi chung, không tiết lộ chi tiết (F11) |
| 401 | `UNAUTHORIZED` | Thiếu token, token sai hoặc hết hạn |
| 401 | `INVALID_CREDENTIALS` | Sai email/số điện thoại hoặc mật khẩu (không phân biệt để tránh dò tài khoản, F12) |
| 401 | `USER_LOCKED` | User bị khóa, kể cả khi dùng token cấp trước đó |
| 403 | `FORBIDDEN` | Đã đăng nhập nhưng không đủ quyền |
| 404 | `USER_NOT_FOUND` | Admin thao tác trên user không tồn tại |
| 404 | `ACCOUNT_NOT_FOUND` | Lịch sử giao dịch của tài khoản không tồn tại hoặc không thuộc mình (TV3); operator khóa tài khoản không tồn tại (F3) |
| 404 | `SENDER_ACCOUNT_NOT_FOUND` | Tài khoản nguồn không tồn tại, không thuộc user đang đăng nhập hoặc là tài khoản quỹ (TV3) |
| 404 | `TARGET_ACCOUNT_NOT_FOUND` | Không có tài khoản đích với số tài khoản đã gửi hoặc đích là tài khoản quỹ (TV3); tra cứu số không tồn tại hoặc tài khoản hệ thống (TV4) |
| 404 | `RECONCILIATION_REPORT_NOT_FOUND` | Không có báo cáo đối soát với id đã gửi (F7) |
| 404 | `FRAUD_FLAG_NOT_FOUND` | Không có cảnh báo bất thường với id đã gửi (F6) |
| 404 | `TRANSACTION_NOT_FOUND` | Giao dịch không tồn tại, hoặc không phải giao dịch của mình (TV3) |
| 404 | `NOTIFICATION_NOT_FOUND` | Thông báo không tồn tại hoặc của người khác (F13) |
| 409 | `EMAIL_ALREADY_EXISTS` | Đăng ký trùng email (F11: email tùy chọn, chỉ lỗi khi có gửi và trùng) |
| 409 | `PHONE_ALREADY_EXISTS` | Đăng ký trùng SĐT, hoặc xin mã OTP cho SĐT đã đăng ký (F11) |
| 409 | `RECONCILIATION_IN_PROGRESS` | Đang có một lần đối soát khác chạy (F7) |
| 409 | `IDEMPOTENCY_CONFLICT` | Cùng Idempotency-Key nhưng khác nội dung (TV3) |
| 409 | `FRAUD_FLAG_ALREADY_REVIEWED` | Xử lý cảnh báo không còn `open`, kể cả khi operator khác vừa xử lý trước; `details.status` là trạng thái hiện tại (F6) |
| 422 | `CANNOT_LOCK_SELF` | Admin tự khóa chính mình |
| 422 | `CANNOT_MODIFY_SYSTEM_ACCOUNT` | Operator/admin cố đổi trạng thái tài khoản quỹ `000000000000` (F3) |
| 422 | `ACCOUNT_CLOSED` | Tài khoản đã đóng là trạng thái cuối, không khóa/mở lại được (F3) |
| 422 | `SENDER_ACCOUNT_NOT_ACTIVE`, `TARGET_ACCOUNT_NOT_ACTIVE` | Tài khoản nguồn hoặc đích không ở trạng thái active, có lưu giao dịch `failed` (TV3) |
| 422 | `INSUFFICIENT_FUNDS` | Số dư không đủ, có lưu giao dịch `failed` (TV3) |
| 422 | `SAME_ACCOUNT` | Chuyển cho chính tài khoản nguồn, không lưu giao dịch `failed` (TV3) |
| 423 | `LOGIN_TEMPORARILY_LOCKED` | Sai mật khẩu đủ 5 lần trong 15 phút, tạm khóa đến khi lần sai cũ nhất rời cửa sổ; `details.retryAfter` (giây). Kiểm tra trước khi chạy bcrypt (F9) |
| 423 | `OTP_ATTEMPTS_EXCEEDED` | Nhập sai mã OTP đủ 5 lần, mã vô hiệu — phải xin mã mới (chờ hết cooldown 60 giây); không có `retryAfter` (F11) |
| 429 | `RATE_LIMITED` | Vượt rate limit: đăng nhập 5 lần/phút theo IP, chuyển khoản 30 lần/phút theo user (F9), xin mã OTP và đăng ký 5 lần/phút theo IP hoặc xin mã trước khi hết cooldown 60 giây theo SĐT (F11); `details.retryAfter` (giây) |
| 429 | `TOO_MANY_STREAMS` | Mở quá 5 stream thông báo cùng lúc (F13) |
| 500 | `INTERNAL_ERROR` | Lỗi hệ thống, tra log bằng `requestId` |
| 503 | `DB_UNAVAILABLE` | `/api/health` không kết nối được database (TV5) |
