# Phase 3: yêu cầu

Khách hàng đăng ký và đăng nhập bằng **số điện thoại**. Đăng ký gồm 2 bước: nhận mã OTP qua SMS để xác minh số điện thoại, rồi tạo tài khoản kèm mật khẩu. Đăng nhập bằng SĐT + mật khẩu, **không dùng OTP**. Staff (operator, auditor, admin) giữ nguyên đăng nhập email + mật khẩu. Email của khách trở thành thông tin hồ sơ tùy chọn, không dùng để đăng nhập.

Kênh gửi SMS được trừu tượng hóa qua interface `SmsSender`: môi trường dev in mã ra console, chế độ sandbox (`OTP_SANDBOX=true`) trả mã trong response để test — sau này thay provider thật (AWS SNS, Twilio) không đụng vào nghiệp vụ OTP.

Đề xuất của TV2 (Châu Anh) ngày 29/11/2026, trình nhóm duyệt. Thiết kế kỹ thuật xem [design.md](design.md), bảng việc xem [task.md](task.md).

## Phụ thuộc

- F9 (rate limit, khóa đăng nhập) **đã merge vào main** (PR #18). F11 tái dùng `RateLimitedGuard` (`429 RATE_LIMITED` kèm `retryAfter`), bảng `login_attempts`, pattern khóa `423` và env `RATE_LIMIT_*_PER_MIN` của F9.
- F12 phải merge sau F11 (cần cột `phone` và luồng đăng ký mới).

## Phân quyền

Các API mới đều **công khai** (không cần đăng nhập): `POST /api/auth/otp/request`, `POST /api/auth/register`, `POST /api/auth/login`. Phân quyền các API hiện có không đổi, auditor vẫn chỉ đọc.

## F11. Đăng ký bằng số điện thoại, xác minh OTP (TV2, tuần 13)

- Đăng ký 2 bước: `POST /api/auth/otp/request` (gửi mã 6 số qua SMS, hạn 5 phút) → `POST /api/auth/register` kèm `otpCode`.
- DTO đăng ký mới (break contract cũ): `phone` bắt buộc, `otpCode` 6 số bắt buộc, `email` **tùy chọn** (chỉ lưu hồ sơ), `fullName` và `password` giữ nguyên quy tắc hiện có.
- Bảng `otp_codes`: mã lưu bcrypt hash, dùng một lần, tối đa 5 lần nhập sai thì mã hết hiệu lực (`423 OTP_ATTEMPTS_EXCEEDED` — lần nhập sau kể cả với mã đúng vẫn `423`), yêu cầu mã mới phải cách 60 giây.
- Kênh SMS qua interface `SmsSender` đặt ở `src/common/sms/`: dev dùng `ConsoleSmsSender` in ra console; `OTP_SANDBOX=true` trả mã trong response; adapter provider thật là việc sau.
- Throttle request OTP theo IP (`429 RATE_LIMITED`, env `RATE_LIMIT_OTP_PER_MIN`, tái dùng guard của F9) và cooldown 60 giây theo SĐT (kiểm tra trong bảng `otp_codes`, không dùng bộ nhớ đếm của throttler để sống qua restart).
- Migration: cột `users.phone` (chuẩn E.164 không dấu, ví dụ `84901234567`, unique), `email` bỏ NOT NULL, bảng `otp_codes`.
- Seed: 3 khách mẫu có SĐT, staff không có SĐT.
- Test: unit (chuẩn hóa SĐT, OtpService) + e2e (đăng ký 2 bước, sai mã, quá 5 lần, trùng SĐT, throttle).

## F12. Đăng nhập bằng số điện thoại (TV2, tuần 13)

- `POST /api/auth/login` đổi DTO: `identifier` là email **hoặc** SĐT (phân loại theo có `@`), mật khẩu không đổi. Staff đăng nhập bằng email như cũ qua cùng endpoint.
- Khóa đăng nhập sai nhiều lần của F9 mở rộng: đếm theo tài khoản, nên email và SĐT của cùng một khách chung một bộ đếm. Identifier không khớp tài khoản nào thì đếm theo identifier đã chuẩn hóa. Giữ nguyên ngưỡng 5 lần sai / 15 phút → `423 LOGIN_TEMPORARILY_LOCKED`.
- Message lỗi `INVALID_CREDENTIALS` đổi thành "Email, số điện thoại hoặc mật khẩu không đúng".
- `GET /api/auth/me` trả thêm `phone`.
- OTP không dùng lúc đăng nhập, không có 2FA.
- Audit log: OTP và đăng nhập ghi theo identifier, không bao giờ ghi mã OTP hay hash vào `metadata`.
- Frontend (TV4): màn hình đăng ký 2 bước (SĐT → nhập OTP → đặt mật khẩu), màn hình đăng nhập đổi nhãn "Email hoặc SĐT".

## Không làm trong phase này

- OTP khi đăng nhập, 2FA/MFA.
- Đổi SĐT, quên mật khẩu qua SMS, khôi phục tài khoản.
- Adapter SMS provider thật (AWS SNS, Twilio) — chỉ để chỗ cắm qua interface `SmsSender`.
- Đăng ký bằng email thuần (break contract cũ, các e2e sửa theo).
- Cập nhật `threat-model.md` — chỉ liệt kê rủi ro trong [design.md](design.md), đưa vào threat model ở PR code.

## Tiêu chí hoàn thành

- `typeorm migration:generate --dryrun` báo không có thay đổi.
- Unit và e2e xanh; e2e chạy được với `OTP_SANDBOX=true` đặt trong `test/support/e2e-env.ts`.
- Đăng ký mới bằng Swagger theo đủ 2 bước, tài khoản tạo kèm tài khoản ngân hàng số dư 0.
- Đăng nhập bằng SĐT của khách và email của staff đều `200`; sai `401`; sai 5 lần OTP → `423`.
- `docs/api.md`, `docs/database.md`, `docs/phase1/kiem-thu-phase-1.md`, `docs/threat-model.md` cập nhật trong cùng PR code tương ứng.

Phần thiết kế API và bảng dưới đây là bản dự kiến để mọi người làm thống nhất. Người phụ trách được chỉnh khi làm, nhưng phải cập nhật [api.md](../api.md), [database.md](../database.md) trong cùng PR.
