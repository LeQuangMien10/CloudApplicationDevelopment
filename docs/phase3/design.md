# Phase 3: thiết kế

API dưới đây là bản dự kiến, khi làm phải đưa vào [api.md](../api.md) đúng format endpoint và bảng lỗi hiện có; thay đổi schema đưa vào [database.md](../database.md); test thủ công thêm vào [kiem-thu-phase-1.md](../phase1/kiem-thu-phase-1.md) mục 5f, 5g (5d, 5e đã là của Issue #11 và F9); rủi ro mục 9 đưa vào [threat-model.md](../threat-model.md). Đặc tả này tự chứa: người làm không cần đọc lại quyết định ở nơi khác.

Yêu cầu xem [spec.md](spec.md), bảng việc xem [task.md](task.md).

## 1. Quyết định: đăng nhập một endpoint hay hai

`POST /api/auth/login` đổi DTO từ `email` sang `identifier` (nhận cả email và SĐT), không thêm endpoint riêng cho SĐT.

| Tiêu chí | A. Một endpoint `identifier` (chọn) | B. Thêm `POST /auth/login/phone` |
|---|---|---|
| Staff đăng nhập email | Không đổi hành vi, cùng endpoint | Endpoint cũ giữ nguyên nhưng có 2 đường đăng nhập |
| Throttle IP và khóa theo identifier (F9) | Một bộ guard, bảng `login_attempts`, audit áp cho mọi đăng nhập | Phải nhân đôi guard, bảng attempts và audit log |
| Frontend | Một form, một nhãn | Form phải chọn endpoint theo loại input |
| Breaking change | Có (DTO `email` → `identifier`, frontend sửa cùng đợt) | Không |

Chọn A: dự án sở hữu cả frontend nên breaking change chấp nhận được, đổi lại không nhân đôi toàn bộ lớp bảo mật của F9. Phân loại identifier trong service: chứa `@` → đường email (chữ thường), còn lại → đường SĐT (chuẩn hóa). Đăng ký thì break sạch contract cũ: DTO mới bắt buộc `phone` + `otpCode`, email tùy chọn; không giữ luồng đăng ký email cho khách.

## 2. Chuẩn hóa số điện thoại

- Hàm `normalizePhone(raw)` đặt ở `backend/src/auth/phone.util.ts`: bỏ mọi ký tự không phải chữ số và `+` ở đầu; bắt đầu bằng `0` thì thay bằng `84`; bắt đầu bằng `+84` hoặc `84` thì giữ nguyên. Kết quả hợp lệ khớp `^84\d{9}$` (11 chữ số, ví dụ `84901234567`), sai thì trả `null`.
- DTO chỉ validate hình dạng đầu vào `^(\+?84|0)\d{9}$` với message "phone phải là số điện thoại di động Việt Nam hợp lệ"; chuẩn hóa làm trong service để unit test dễ.
- Lưu DB: `varchar(15)` (dự phòng cho E.164 tối đa 15 số), unique **partial index** `WHERE phone IS NOT NULL` — staff không có SĐT, nhiều dòng NULL không vi phạm unique.
- Đăng nhập: identifier không chứa `@` thì chuẩn hóa rồi tra cứu; SĐT sai format coi như thông tin đăng nhập sai và vẫn đi qua đường bcrypt dummy để không lộ thông tin.

## 3. API

### `POST /api/auth/otp/request` → `200` (công khai; POST mặc định là 201 nên dùng `@HttpCode(HttpStatus.OK)` như `login` đang làm)

```json
// request
{ "phone": "0901234567" }
// response (OTP_SANDBOX=true)
{ "expiresIn": 300, "debugCode": "123456" }
// response (thường)
{ "expiresIn": 300 }
```

Luồng: chuẩn hóa SĐT → SĐT đã có user thì `409` → **cooldown 60 giây theo SĐT** (kiểm tra trong DB: dòng `otp_codes` mới nhất của SĐT đó có `created_at` trong 60 giây gần đây thì `429` kèm `retryAfter` — index `(phone, created_at DESC)` có sẵn; chọn kiểm DB thay vì bộ nhớ đếm của throttler để cooldown sống qua restart và dùng chung khi chạy nhiều backend) → vô hiệu hóa mã cũ chưa dùng của SĐT đó (`UPDATE otp_codes SET consumed_at = now()`) → sinh mã 6 số, bcrypt hash, INSERT → gửi qua `SmsSender`. `debugCode` **chỉ xuất hiện khi `OTP_SANDBOX=true`** (pattern test mode của Twilio Verify), không bao giờ trả ở môi trường thật.

| HTTP | Code | Khi nào |
|---|---|---|
| 400 | `VALIDATION_ERROR` | `phone` sai format |
| 409 | `PHONE_ALREADY_EXISTS` | Số điện thoại đã đăng ký — "Số điện thoại đã được sử dụng" |
| 429 | `RATE_LIMITED` | Vượt throttle theo IP hoặc yêu cầu mã mới trước khi hết cooldown 60 giây theo SĐT; `details.retryAfter` (giây) như F9 |

### `POST /api/auth/register` → `201` (công khai, đổi contract)

```json
// request
{ "fullName": "Nguyễn Văn An", "phone": "0901234567", "otpCode": "123456", "email": "an@example.com", "password": "Password@123" }
// response
{ "id": "<uuid>", "fullName": "Nguyễn Văn An", "phone": "84901234567", "email": "an@example.com", "accountNumber": "123456789013" }
```

DTO: `fullName` giữ nguyên (`@MinLength(2) @MaxLength(100)`); `phone` validate `^(\+?84|0)\d{9}$`; `otpCode` `@Matches(/^\d{6}$/)` — "otpCode phải gồm 6 chữ số"; `email` `@IsOptional() @IsEmail() @MaxLength(255)` + `@Transform(toLowerTrim)` (tái dùng helper hiện có); `password` giữ nguyên (8–72 ký tự, có chữ và số). `email` không gửi thì response trả `"email": null`.

Luồng theo **cấu trúc hai pha**: lỗi chỉ được ném **sau khi** transaction đã commit. Ném lỗi bên trong transaction thì PostgreSQL rollback cả lệnh tăng `attempts`, giới hạn 5 lần sai mất tác dụng. Tăng `attempts` cũng phải nằm **trong** transaction, khi vẫn giữ khóa dòng otp; tăng sau khi đã nhả khóa thì mở ra race ở mục 9.

- **Pha 1, trong DB transaction:** `SELECT ... FOR UPDATE` dòng otp mới nhất theo SĐT → mã hết lượt (`attempts` ≥ 5) thì trả `{ ok: false, reason: 'max_attempts' }` ngay, không so khớp bcrypt → so khớp mã bằng bcrypt → hết hạn, đã dùng hoặc sai thì `UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1 RETURNING attempts` **bằng `manager` của transaction**, rồi transaction **trả về kết quả** `{ ok: false, reason, attempts }` và commit bình thường, không ném lỗi. Mã đúng thì INSERT User + Account (số dư 0, tái dùng logic tạo tài khoản của đăng ký hiện tại) → `UPDATE otp_codes SET consumed_at = now()` → `AuditService.log(manager, ...)` action `auth_otp_verified` + `auth_register` → commit.
- **Pha 2, sau khi transaction đã commit:** luồng thất bại ghi audit `auth_otp_failed` (standalone) rồi ném `400 OTP_INVALID`, hoặc `423 OTP_ATTEMPTS_EXCEEDED` khi `attempts` trả về đã chạm 5. **Lần nhập thứ 6 kể cả với mã đúng vẫn `423`**: mã hết lượt là mã chết.
- e2e ghim đúng lỗi này: sai 5 lần → lần thứ 6 gửi mã đúng vẫn `423` (`register-phone.e2e-spec.ts` trong PR code F11).
- e2e thứ hai ghim race: gửi song song 10 request đăng ký với 10 mã sai khác nhau cho cùng một SĐT. Kết quả: đúng 4 response `400 OTP_INVALID`, 6 response `423 OTP_ATTEMPTS_EXCEEDED` (lần sai thứ 5 và 5 request đến sau khi mã đã hết lượt), và `otp_codes.attempts` của dòng đó bằng 5. Nếu tăng `attempts` sau khi nhả khóa, các request xếp hàng sau đều đọc thấy `attempts` cũ và số lần được so khớp vượt quá 5.

Ghi chú: so khớp bcrypt diễn ra **trong** transaction đang giữ `FOR UPDATE`, lệch với ghi chú "hash trước transaction" của `auth.service.ts` hiện tại. Chấp nhận có chủ đích vì kết quả so khớp, `consumed_at` và việc tăng `attempts` phải cùng nằm dưới một khóa (khoảng 100 ms giữ khóa dòng otp, chấp nhận được ở quy mô này).

| HTTP | Code | Khi nào |
|---|---|---|
| 400 | `VALIDATION_ERROR` | DTO sai |
| 400 | `OTP_INVALID` | Mã sai, đã dùng hoặc hết hạn — một mã lỗi chung, không tiết lộ chi tiết |
| 423 | `OTP_ATTEMPTS_EXCEEDED` | Nhập sai đủ 5 lần — "Bạn đã nhập sai mã quá nhiều lần, hãy yêu cầu mã mới". Không có `retryAfter` (khác F9): phải yêu cầu mã mới |
| 409 | `PHONE_ALREADY_EXISTS` | SĐT trùng do race (unique violation `users_phone_key`, bắt bằng `isUniqueViolation` như `users_email_key` hiện có) |
| 409 | `EMAIL_ALREADY_EXISTS` | Gửi email tùy chọn nhưng email đã có người dùng |

### `POST /api/auth/login` → `200` (đổi DTO)

```json
// request
{ "identifier": "84901234567", "password": "Password@123" }
// response
{ "accessToken": "<jwt>", "expiresIn": 900 }
```

DTO: `identifier` `@Transform(toLowerTrim) @IsString() @MinLength(3) @MaxLength(255)` (trim + chữ thường như `LoginDto` hiện có, giữ viền hành vi cũ); `password` giữ nguyên. Có `@` → tra cứu theo email (chữ thường), không → chuẩn hóa SĐT rồi tra cứu theo `phone`; một trong hai không thấy thì so khớp với `DUMMY_HASH` như hiện tại. JWT payload `{ sub, role }` và `JWT_EXPIRES_IN` không đổi; `jwt.strategy` vẫn query DB mỗi request nên khóa user có hiệu lực với token cũ.

| HTTP | Code | Khi nào |
|---|---|---|
| 400 | `VALIDATION_ERROR` | DTO sai |
| 401 | `INVALID_CREDENTIALS` | Sai thông tin — message mới: "Email, số điện thoại hoặc mật khẩu không đúng" |
| 401 | `USER_LOCKED` | Mật khẩu đúng nhưng user bị admin khóa (không ghi `login_attempts` — giữ nguyên rule của F9) |
| 423 | `LOGIN_TEMPORARILY_LOCKED` | Sai đủ 5 lần trong 15 phút theo identifier (F9), `details.retryAfter` |
| 429 | `RATE_LIMITED` | Vượt throttle đăng nhập theo IP (F9) |

### `GET /api/auth/me` → `200`

Response thêm `"phone": "84901234567"` (staff: `"phone": null`). Không đổi guard.

## 4. Migration và schema

PR F11: một migration `backend/src/database/migrations/1761100000000-AddPhoneAndOtpCodes.ts` (timestamp tăng dần: main đã dùng 17604–17609 cho F9 và 17610 cho `CreateFraudFlags` của F6 — PR #29), SQL thuần qua `q.query()`, `down` revoke quyền trước khi drop:

```sql
-- up
ALTER TABLE users ADD COLUMN phone varchar(15);
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
CREATE UNIQUE INDEX users_phone_key ON users (phone) WHERE phone IS NOT NULL;
CREATE TABLE otp_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone varchar(15) NOT NULL,
  code_hash varchar(255) NOT NULL,
  purpose varchar(20) NOT NULL DEFAULT 'register',
  attempts smallint NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  expires_at timestamptz NOT NULL,
  request_ip inet,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_otp_codes_phone_created ON otp_codes (phone, created_at DESC);
REVOKE ALL ON otp_codes FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON otp_codes TO banking_app;

-- down
REVOKE ALL ON otp_codes FROM banking_app;
DROP TABLE otp_codes;
DROP INDEX users_phone_key;
ALTER TABLE users ALTER COLUMN email SET NOT NULL;  -- chỉ chạy được khi chưa có khách đăng ký không email; thực tế chỉ áp dụng trên DB dev qua db:reset
ALTER TABLE users DROP COLUMN phone;
```

- `otp_codes` **không append-only** như `audit_logs` vì cần `UPDATE` (tăng `attempts`, đánh dấu `consumed_at`) — không tạo trigger, kiểm soát bằng GRANT: `banking_app` không có `DELETE`. Không cần job dọn: mọi truy vấn lọc theo `expires_at`/`consumed_at` nên dòng cũ vô hại.
- Entity `OtpCode` mới đăng ký vào `backend/src/database/entities.ts`; `User` thêm `phone` nullable. Bắt buộc `typeorm migration:generate --dryrun` báo 0 diff (quy ước CLAUDE.md).
- Cột `email` vẫn giữ unique constraint — PostgreSQL cho phép nhiều dòng NULL.
- `login_attempts` của F9 **không đổi schema** trong phase 3: cột `email_norm` giữ nguyên tên, ý nghĩa mở rộng thành khóa bộ đếm theo tài khoản: SĐT của user, không có SĐT thì email; identifier không khớp tài khoản nào thì ghi identifier đã chuẩn hóa. Không dùng `user:<id>` vì identifier thô người gọi tự gõ có thể trùng chuỗi đó. Ghi chú ở `database.md`.
- `email` thành nullable thì các chỗ đang khai báo `email: string` phải đổi theo `email: string | null`, liệt kê để không lọt: `User.email` (`user.entity.ts`), `RequestUser.email` (`jwt.strategy.ts`), response của `admin-users.controller.ts` (TypeScript không lỗi nhưng JSON có thể `null` — admin list hiển thị), `useAuthStore` ở frontend (TV4; F11 thuần khách không email chưa đăng nhập được nên `/me` chưa trả null email — vỡ thật khi F12 mở đăng nhập bằng SĐT).

## 5. Tham số OTP và biến môi trường

| Tham số | Giá trị | Cài ở đâu |
|---|---|---|
| Độ dài mã | 6 chữ số, sinh bằng `randomInt` của `crypto` | hằng `OTP_LENGTH` trong `OtpService` |
| Hash | bcrypt cost 12 (giống đăng ký) | hằng |
| Hạn dùng | 5 phút (`expiresIn: 300`) | hằng `OTP_TTL_SECONDS = 300` |
| Dùng một lần | `consumed_at` set trong cùng transaction tạo user | logic |
| Nhập sai tối đa | 5 lần → mã vô hiệu, `423 OTP_ATTEMPTS_EXCEEDED` | hằng `OTP_MAX_ATTEMPTS = 5` |
| Cooldown yêu cầu lại | 60 giây theo SĐT → `429 RATE_LIMITED` | kiểm tra **trong DB**: dòng `otp_codes` mới nhất của SĐT (đã chuẩn hóa — `0901234567` và `+84901234567` là một key) có `created_at` trong 60 giây thì `429` kèm `retryAfter`. Không dùng bộ nhớ đếm của throttler cho cooldown: sống qua restart, chạy nhiều backend dùng chung, và guard không phải đọc body thô trước ValidationPipe |
| Throttle theo IP | `RATE_LIMIT_OTP_PER_MIN` (mặc định 5/phút) → `429` | throttler track `otp-ip`, đọc env lúc request như F9 |

Ngưỡng nghiệp vụ là hằng số trong code như cách F9 làm (`LOCKOUT_THRESHOLD`); chỉ ngưỡng throttle là env. Env mới thêm vào `.env.example` ở gốc repo (file dùng chung cho docker-compose và backend):

```
# Phase 3 (TV2, F11). Ngưỡng OTP request mỗi phút theo IP; bỏ trống thì dùng mặc định trong code
RATE_LIMIT_OTP_PER_MIN=5
# Kênh gửi SMS. Chỉ có 'console' (in ra log). Bật chế độ test trả mã OTP trong response
SMS_PROVIDER=console
OTP_SANDBOX=false
```

e2e đặt `OTP_SANDBOX=true` và `RATE_LIMIT_OTP_PER_MIN=1000` trong `test/support/e2e-env.ts`; riêng spec test throttle tự đặt ngưỡng thấp như cách F9 làm.

## 6. SmsSender

Đặt ở `backend/src/common/sms/` (không phải `src/auth/`) vì các tính năng sau (quên mật khẩu, thông báo) cũng gửi SMS:

- `sms-sender.interface.ts`: `export interface SmsSender { sendSms(phone: string, message: string): Promise<void> }`
- `console-sms.sender.ts`: `ConsoleSmsSender` — `Logger.log(`[SMS -> ${phone}] ${message}`)`, luôn resolve.
- `sms.module.ts`: provider token `'SMS_SENDER'`, factory đọc `process.env.SMS_PROVIDER`: bỏ trống hoặc `'console'` → `ConsoleSmsSender`; giá trị khác (ví dụ `'sns'` khi chưa có adapter) → **ném lỗi lúc bootstrap** để không tưởng rằng đã gửi SMS thật. Đồng thời `OTP_SANDBOX=true` chỉ hợp lệ khi `SMS_PROVIDER=console` — tổ hợp khác cũng fail-fast lúc bootstrap, tránh trường hợp trả `debugCode` trong response trong khi đang gửi SMS thật. Adapter `SnsSmsSender` là việc sau, thêm vào factory là xong.

`OtpService` đặt ở `backend/src/auth/otp.service.ts` (nghiệp vụ OTP thuộc auth). `AuthModule` thêm `TypeOrmModule.forFeature([OtpCode])`, `imports: [SmsModule]`; `OtpService` inject `@Inject('SMS_SENDER')`.

## 7. Audit log

Cột `action` là varchar nên thêm action không cần migration. Không bao giờ ghi mã OTP thô hay `code_hash` vào `metadata`.

| Action | Ghi bằng | metadata |
|---|---|---|
| `auth_otp_requested` | `logStandalone` | `{ phone, sandbox: boolean }` |
| `auth_otp_failed` | `logStandalone` | `{ phone, reason: 'no_row' \| 'wrong_code' \| 'expired' \| 'consumed' \| 'max_attempts' }` (lỗi thứ 5 của một mã ghi `max_attempts`) |
| `auth_otp_verified` | `log(manager)` trong transaction đăng ký | `{ phone }` |
| `auth_register` (có sẵn) | `log(manager)` | thêm `phone` vào metadata hiện có |
| `auth_login_success/failed/locked` (có sẵn, F9) | như hiện tại | `metadata.email` đổi thành `metadata.identifier` |

## 8. Sequence

Đăng ký bằng SĐT:

```mermaid
sequenceDiagram
    autonumber
    actor C as Client (frontend)
    participant AC as AuthController
    participant OS as OtpService
    participant SS as SmsSender (console)
    participant DB as PostgreSQL
    participant AS as AuthService

    C->>+AC: POST /api/auth/otp/request { phone }
    AC->>+OS: request(phone)
    OS->>OS: normalizePhone
    alt SĐT đã có user
        OS-->>C: 409 { code: "PHONE_ALREADY_EXISTS" }
    else SĐT mới
        OS->>DB: otp_codes mới nhất của SĐT<br/>có created_at trong 60 giây?
        OS-->>C: còn cooldown → 429 RATE_LIMITED kèm retryAfter
        OS->>DB: UPDATE otp_codes SET consumed_at = now()<br/>(vô hiệu mã cũ)
        OS->>DB: INSERT otp_codes (code_hash bcrypt, expires_at +5 phút)
        OS->>SS: sendSms(phone, "Ma OTP: 123456")
        OS-->>C: 200 { expiresIn: 300, debugCode? }
    end
    deactivate OS
    C->>AC: POST /api/auth/register { fullName, phone, otpCode, password }
    AC->>+AS: register(dto)
    AS->>DB: BEGIN; SELECT otp FOR UPDATE; so khớp bcrypt
    alt mã hết lượt / hết hạn / đã dùng / sai
        AS->>DB: UPDATE attempts = attempts + 1 (vẫn giữ khóa, trừ khi đã hết lượt)
        AS->>DB: COMMIT, trả outcome { ok: false, reason, attempts }
        AS->>DB: audit auth_otp_failed (standalone)
        AS-->>C: 400 OTP_INVALID (attempts chạm 5: 423;<br/>lần 6 gửi mã đúng vẫn 423)
    else mã đúng
        AS->>DB: INSERT users + accounts (số dư 0)
        AS->>DB: UPDATE otp_codes SET consumed_at = now()
        AS->>DB: INSERT audit_logs auth_otp_verified + auth_register
        AS->>DB: COMMIT
        AS-->>C: 201 { id, fullName, phone, email, accountNumber }
    end
    deactivate AS
    deactivate AC
```

Đăng nhập bằng identifier:

```mermaid
sequenceDiagram
    autonumber
    actor C as Client (frontend)
    participant LG as LoginThrottlerGuard (F9)
    participant AC as AuthController
    participant AS as AuthService
    participant LA as LoginAttemptsService (F9)
    participant DB as PostgreSQL
    participant JS as JwtService

    C->>+LG: POST /api/auth/login { identifier, password }
    alt vượt throttle theo IP
        LG-->>C: 429 { code: "RATE_LIMITED", details.retryAfter }
    else còn lượt
        LG->>+AC: login(dto)
        AC->>+AS: login(dto)
        AS->>AS: identifier có @ ?<br/>đường email : normalizePhone
        AS->>DB: SELECT user theo email hoặc phone<br/>(kèm password_hash)
        AS->>+LA: recentFailures(bucket)<br/>bucket = SĐT của user, không có thì email,<br/>không thấy user thì identifier đã chuẩn hóa
        LA->>+DB: Đếm fail liên tiếp trong 15 phút
        alt đủ 5 lần sai
            LA-->>AS: >= 5
            AS->>DB: audit auth_login_locked (standalone)
            AS-->>C: 423 { code: "LOGIN_TEMPORARILY_LOCKED", details.retryAfter }
        else dưới ngưỡng
            alt không thấy user hoặc bcrypt sai
                AS->>DB: record attempt false + audit auth_login_failed
                AS-->>C: 401 { code: "INVALID_CREDENTIALS" }
            else mật khẩu đúng, user locked
                AS-->>C: 401 { code: "USER_LOCKED" } (không ghi attempt)
            else mật khẩu đúng, active
                AS->>DB: record attempt true (reset bộ đếm)
                AS->>+JS: signAsync({ sub, role })
                JS-->>-AS: accessToken
                AS->>DB: audit auth_login_success
                AS-->>C: 200 { accessToken, expiresIn: 900 }
            end
        end
    end
    deactivate LA
    deactivate DB
    deactivate AS
    deactivate AC
    deactivate LG
```

## 9. Rủi ro bảo mật (đưa vào threat-model.md ở PR code)

| Rủi ro | Thiết kế đã chặn | Còn lại |
|---|---|---|
| Brute-force OTP | 6 số, bcrypt hash, 5 lần sai/mã, hạn 5 phút, cooldown 60s, throttle IP | Dò qua nhiều mã khác nhau còn khả thi nếu không throttle theo SĐT toàn cục |
| SMS pumping (lợi dụng request OTP công khai để tốn tiền SMS) | Throttle IP, cooldown theo SĐT, sandbox mặc định tắt | Khi bật provider thật phải có cap chi phí; đây là lý do để provider thật ngoài phase này |
| Enumeration SĐT | `409 PHONE_ALREADY_EXISTS` lộ SĐT nào đã đăng ký — chấp nhận vì khớp pattern `EMAIL_ALREADY_EXISTS` hiện có | Phương án silent-drop (trả 200 như gửi thật) ghi ở phần việc sau nếu nhóm muốn |
| Verify đồng thời nhiều request (TOCTOU) | `SELECT ... FOR UPDATE` dòng otp trong transaction; kiểm tra, so khớp và tăng `attempts` cùng dưới một khóa nên request song song không vượt quá 5 lần so khớp; race tạo user chặn bằng unique `users_phone_key` | |
| Timing attack khi đăng nhập | Giữ pattern `DUMMY_HASH` cho cả đường email và đường SĐT | — |

## 10. Test

Unit (pattern `auth.service.spec.ts`: `vi.mock('bcrypt')`, inject constructor thủ công):

- `backend/src/auth/phone.util.spec.ts`: `0901234567` → `84901234567`, `+84901234567` → `84901234567`, `84901234567` giữ nguyên, chữ hoặc sai độ dài → `null`.
- `backend/src/auth/otp.service.spec.ts`: mock repo + `SMS_SENDER` — TTL đúng 5 phút, request mới vô hiệu mã cũ, attempts chạm 5 → 423, `debugCode` chỉ có khi `OTP_SANDBOX=true`.
- Mở rộng `backend/src/auth/auth.service.spec.ts`: phân loại identifier email/SĐT, `PHONE_ALREADY_EXISTS` bắt từ `users_phone_key`, message `INVALID_CREDENTIALS` mới.

e2e (pattern hiện có: `Test.createTestingModule` + `setupApp` + supertest vào `/api/...`):

- `backend/test/otp-request.e2e-spec.ts`: `200` có `debugCode`; gọi lại trong 60 giây → `429` (cooldown); vượt ngưỡng IP → `429`; SĐT đã đăng ký → `409`; format sai → `400`.
- `backend/test/register-phone.e2e-spec.ts`: đăng ký đủ 2 bước → `201` có `phone`, `accountNumber`; không gửi email → `201` và `/me` trả `email: null`; sai `otpCode` → `400 OTP_INVALID`; sai 5 lần → `423`; 10 request sai song song → đúng 4 lần `400`, 6 lần `423`, `attempts = 5` (mục 3); mã hết hạn (UPDATE `expires_at` về quá khứ bằng owner data source như cách F9 làm trong `login-lockout.e2e-spec.ts`); SĐT trùng → `409`.
- `backend/test/login-identifier.e2e-spec.ts`: đăng nhập bằng SĐT khách → `200`; bằng email staff → `200`; sai → `401` message mới; sai 5 lần theo SĐT → đúng mật khẩu vẫn `423`; `429` theo IP.
- **Sửa e2e cũ vì hai break contract của phase này** (rà bằng `grep -rl 'auth/register\|auth/login' backend/test`):
  - Đổi DTO đăng ký ảnh hưởng 6 file gọi `/api/auth/register`: `app`, `audit`, `roles` (gọi trực tiếp), `login-lockout` (helper `register` của F9), `operator-accounts` và `operator-account-lookup` (helper `registerCustomer` viết inline) — tách helper dùng chung `backend/test/support/register-customer.ts` theo luồng SĐT + `debugCode` mới. Các file còn lại (`transfer`, `accounts`, `accounts-lookup`, `rollback`, `deadlock`, `outbox-worker`, `reconciliation`, `stuck-transactions`) dùng user seed, không gọi register, không vỡ.
  - Đổi `email` → `identifier` ở login ảnh hưởng 8 file e2e: `app`, `audit`, `login-ip-rate-limit`, `login-lockout`, `operator-account-lookup`, `operator-accounts`, `roles`, `transfer-rate-limit`, và collection `backend/test/postman/transactions.postman_collection.json` — body `{ email, password }` đổi thành `{ identifier, password }`.
  Đây là khoản việc lớn nhất của F12.

## 11. Seed

`backend/src/database/seed.ts` (chỉ chạy khi DB rỗng): 3 khách mẫu thêm `phone: '84901234567' | '84901234568' | '84901234569'`, giữ email để minh họa email tùy chọn; staff không có SĐT. Console output thêm cột phone. Không seed OTP.
