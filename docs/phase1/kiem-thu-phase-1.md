# Kiểm thử nghiệm thu Phase 1

Dùng trong buổi họp tổng kết Phase 1 và chạy lại mỗi khi có thay đổi lớn trước demo. Một người chia sẻ màn hình chạy, cả nhóm theo dõi. Mỗi mục đạt thì đánh dấu `[x]`, lỗi thì tạo GitHub Issue, ghi số Issue vào cột ghi chú.

## 0. Chuẩn bị (máy sạch)

```bash
git checkout main && git pull
docker compose down -v                  # xóa DB cũ
docker compose up -d --build            # db + backend
docker compose run --rm migrate node dist/database/seed.js
curl http://localhost:3000/api/health   # {"status":"ok","db":"up",...}

cd frontend
cp .env.example .env                    # VITE_API_URL=http://localhost:3000/api
npm ci && npm run dev                   # http://localhost:5173
```

Tài khoản mẫu: `an@example.com`, `binh@example.com`, `chi@example.com` (mật khẩu `Password@123`), `admin@bank.local` (`Admin@123`), `operator@bank.local` và `auditor@bank.local` (mật khẩu `Staff@123`).

| # | Kiểm tra | Kết quả mong đợi | Đạt | Ghi chú |
|---|---|---|---|---|
| 0.1 | `docker compose up -d --build` trên máy sạch | Backend `healthy`, không khởi động lại liên tục | [ ] | |
| 0.2 | Swagger `http://localhost:3000/api/docs` | Mở được, có đủ các API trong `docs/api.md` | [ ] | |
| 0.3 | `npm run build` và `npm run lint` trong `frontend/` | Không lỗi | [ ] | |

## 1. Đăng ký, đăng nhập, đăng xuất

| # | Thao tác | Kết quả mong đợi | Đạt | Ghi chú |
|---|---|---|---|---|
| 1.1 | Đăng ký user mới, mật khẩu `Password@123` | Thành công, có số tài khoản 12 chữ số, số dư 0 | [ ] | |
| 1.2 | Đăng ký lại cùng email | Báo "Email đã được sử dụng" | [ ] | |
| 1.3 | Đăng ký mật khẩu `abcdefgh` (không có số) | Báo lỗi mật khẩu | [ ] | |
| 1.4 | Đăng nhập sai mật khẩu | Báo "Email hoặc mật khẩu không đúng" | [ ] | |
| 1.5 | Đăng nhập `an@example.com` | Vào trang tổng quan | [ ] | |
| 1.6 | Chưa đăng nhập, gõ thẳng `/transfer` | Bị chuyển về `/login` | [ ] | |
| 1.7 | Đăng xuất, bấm nút Back của trình duyệt | Không xem được dữ liệu, phải đăng nhập lại | [ ] | |

## 2. Xem số dư

| # | Thao tác | Kết quả mong đợi | Đạt | Ghi chú |
|---|---|---|---|---|
| 2.1 | An xem trang tổng quan | Số tài khoản `100000000001`, số dư 10.000.000 VND | [ ] | |
| 2.2 | Tắt backend (`docker compose stop backend`), tải lại trang | Báo lỗi rõ ràng, **không hiện số dư giả** | [ ] | |

## 3. Chuyển khoản

| # | Thao tác | Kết quả mong đợi | Đạt | Ghi chú |
|---|---|---|---|---|
| 3.1 | An chuyển 50.000 cho `100000000002` | Thành công, số dư An còn 9.950.000 | [ ] | |
| 3.2 | Bình đăng nhập xem số dư | 5.050.000 | [ ] | |
| 3.3 | Chi (số dư 0) chuyển 1.000 cho An | Báo số dư không đủ, số dư không đổi | [ ] | |
| 3.4 | An chuyển cho chính `100000000001` | Báo không chuyển cho chính mình được | [ ] | |
| 3.5 | An chuyển cho `199999999999` | Báo không tìm thấy tài khoản nhận | [ ] | |
| 3.6 | Số tiền 0, số âm, `1.234` | Bị chặn, không tạo giao dịch | [ ] | |
| 3.7 | Bấm nút chuyển liên tục nhiều lần | Nút bị khóa khi đang gửi, chỉ có 1 giao dịch | [ ] | |
| 3.8 | Gửi 2 lần cùng `Idempotency-Key` bằng Swagger hoặc curl (mục 6) | Lần 2 trả lại kết quả cũ, chỉ trừ tiền 1 lần | [ ] | |
| 3.9 | An chuyển `1000000000.01` | Báo vượt hạn mức 1.000.000.000đ (`400 AMOUNT_LIMIT_EXCEEDED`), không tạo giao dịch | [ ] | |

## 4. Lịch sử giao dịch

| # | Thao tác | Kết quả mong đợi | Đạt | Ghi chú |
|---|---|---|---|---|
| 4.1 | An xem lịch sử | Có giao dịch 3.1 là tiền ra, có khoản nạp ban đầu là tiền vào, mới nhất trước | [ ] | |
| 4.2 | Bình xem lịch sử | Giao dịch 3.1 là tiền vào | [ ] | |
| 4.3 | Chi xem chi tiết giao dịch của An và Bình (gọi `GET /api/transactions/:id`) | `404`, không xem được | [ ] | |
| 4.4 | Tạo hơn 10 giao dịch rồi chuyển trang | Phân trang đúng | [ ] | |

## 5. Admin (bonus, làm bằng Swagger)

| # | Thao tác | Kết quả mong đợi | Đạt | Ghi chú |
|---|---|---|---|---|
| 5.1 | Admin xem danh sách user | Có đủ user, không lộ `passwordHash` | [ ] | |
| 5.2 | Admin khóa Chi, Chi đang đăng nhập bấm sang trang khác | Bị đăng xuất, báo tài khoản bị khóa | [ ] | |
| 5.3 | Chi đăng nhập lại | Bị từ chối | [ ] | |
| 5.4 | Customer gọi `GET /api/admin/users` | `403` | [ ] | |

## 5b. Vai trò Operator, Auditor và audit log (F1, F2 — làm bằng Swagger)

| # | Thao tác | Kết quả mong đợi | Đạt | Ghi chú |
|---|---|---|---|---|
| 5b.1 | Đăng nhập `operator@bank.local`, `auditor@bank.local` | Thành công, `/auth/me` trả role tương ứng | [ ] | |
| 5b.2 | Operator, auditor gọi `GET /api/admin/users` | `403` (khóa user chỉ dành cho admin) | [ ] | |
| 5b.3 | Đăng nhập sai mật khẩu vài lần, auditor gọi `GET /api/audit-logs?action=auth_login_failed` | Có dòng log, `metadata.reason = invalid_credentials`, không chứa mật khẩu | [ ] | |
| 5b.4 | Đăng nhập đúng, xem `auth_login_success` | Có dòng log kèm `actorId` | [ ] | |
| 5b.5 | Admin khóa một user, auditor xem audit log | Có dòng `user_locked`, `actorRole = admin` | [ ] | |
| 5b.6 | Customer gọi `GET /api/audit-logs` | `403` | [ ] | |
| 5b.7 | Đăng ký user mới, xem audit log theo `requestId` của request đăng ký | Có `auth_register` với `requestId` khớp header `X-Request-Id` | [ ] | |

## 5c. Operator khóa, mở tài khoản ngân hàng (F3 — làm bằng Swagger)

| # | Thao tác | Kết quả mong đợi | Đạt | Ghi chú |
|---|---|---|---|---|
| 5c.1 | Operator `PATCH /api/operator/accounts/:id/status` khóa tài khoản của An (có reason) | `200`, `status = frozen` | [ ] | |
| 5c.2 | An đăng nhập, xem số dư | Vẫn xem được (khác khóa user) | [ ] | |
| 5c.3 | An chuyển đi và nhận một khoản chuyển vào | Đều `422 SENDER/TARGET_ACCOUNT_NOT_ACTIVE` | [ ] | |
| 5c.4 | Operator mở lại tài khoản, An chuyển khoản | Chuyển bình thường | [ ] | |
| 5c.5 | Khóa không có `reason` | `400 VALIDATION_ERROR` | [ ] | |
| 5c.6 | Khóa tài khoản quỹ `000000000000` | `422 CANNOT_MODIFY_SYSTEM_ACCOUNT` | [ ] | |
| 5c.7 | Customer và auditor gọi API này | `403` | [ ] | |
| 5c.8 | Auditor xem audit log sau khi khóa/mở | Có `account_frozen` và `account_unfrozen` kèm `reason` | [ ] | |
| 5c.9 | Đặt `status='closed'` bằng SQL cho một tài khoản, rồi khóa và mở bằng API | Đều `422 ACCOUNT_CLOSED`, không có log mới | [ ] | |

## 5d. Operator, Auditor tra cứu tài khoản theo số tài khoản (Issue #11, làm bằng Swagger)

| # | Thao tác | Kết quả mong đợi | Đạt | Ghi chú |
|---|---|---|---|---|
| 5d.1 | Operator `GET /api/operator/accounts?accountNumber=<số tài khoản của An>` | `200`, có `id`, `fullName`, `status`, `balance`, `currency`, `isSystem: false` | [ ] | |
| 5d.2 | Auditor gọi như 5d.1 | `200` nhưng **không có** `balance`, `currency` | [ ] | |
| 5d.3 | Admin gọi như 5d.1 | `200`, đủ trường như operator | [ ] | |
| 5d.4 | Customer gọi API này | `403 FORBIDDEN` | [ ] | |
| 5d.5 | Gọi không có token | `401` | [ ] | |
| 5d.6 | Tra cứu số không tồn tại `999999999999` | `404 ACCOUNT_NOT_FOUND` | [ ] | |
| 5d.7 | Tra cứu số 11 chữ số, số có chữ cái, thiếu tham số | Đều `400 VALIDATION_ERROR` | [ ] | |
| 5d.8 | Tra cứu tài khoản quỹ `000000000000` | `200` với `isSystem: true` (khác tra cứu khách hàng trả 404) | [ ] | |
| 5d.9 | Lấy `id` từ 5d.1 rồi gọi `PATCH /api/operator/accounts/:id/status` | Khóa/mở thành công (kết nối 2 API ở màn hình Operator) | [ ] | |

## 5e. Rate limit và khóa đăng nhập (F9, làm bằng Swagger)

| # | Thao tác | Kết quả mong đợi | Đạt | Ghi chú |
|---|---|---|---|---|
| 5e.1 | Đăng nhập sai mật khẩu 6 lần liên tiếp (cùng IP) | 5 lần đầu `401 INVALID_CREDENTIALS`, lần 6 `429 RATE_LIMITED` kèm `details.retryAfter` | [ ] | |
| 5e.2 | Chờ `retryAfter` giây rồi đăng nhập sai tiếp bằng **email mới** | Về lại `401` (không còn bị 429; email cũ của 5e.1 vẫn `423` vì đã đủ 5 lần sai) | [ ] | |
| 5e.3 | Sai mật khẩu một email 5 lần trong 15 phút, rồi đăng nhập ĐÚNG mật khẩu | `423 LOGIN_TEMPORARILY_LOCKED` kèm `details.retryAfter` ≤ 900. Lưu ý: làm ngay sau 5e.1 thì thấy `429` trước (IP còn bị chặn ~60s) — chờ hết block hoặc tăng `RATE_LIMIT_LOGIN_PER_MIN` để thấy `423` | [ ] | |
| 5e.4 | Auditor `GET /api/audit-logs?action=auth_login_locked` | Có dòng `auth_login_locked` cho email bị khóa | [ ] | |
| 5e.5 | Chuyển khoản 31 lần trong một phút bằng cùng một user | 30 lần đầu `201`, lần 31 `429 RATE_LIMITED` | [ ] | |
| 5e.6 | Trong khi 5e.5, user khác chuyển khoản bình thường | Vẫn `201` (đếm theo user, không vạ lây) | [ ] | |
| 5e.7 | Đăng nhập đúng giữa chuỗi sai (chưa đủ 5 lần) rồi sai tiếp 4 lần nữa, đăng nhập đúng | Vẫn vào được — thành công giữa chừng đưa bộ đếm về 0 | [ ] | |
| 5e.8 | `docker compose exec db psql -U bank -d banking -c "UPDATE login_attempts SET success = true WHERE email_norm = '...';"` bằng user `bank` | Sửa được (owner), còn bằng `bank_app` thì lỗi `permission denied` | [ ] | |

## 5f. Đăng ký bằng số điện thoại, xác minh OTP (F11, làm bằng Swagger)

Chạy với `OTP_SANDBOX=true` trong `.env` để Swagger đọc được mã từ response.

| # | Thao tác | Kết quả mong đợi | Đạt | Ghi chú |
|---|---|---|---|---|
| 5f.1 | `POST /api/auth/otp/request` với SĐT mới dạng `0901234567` | `200` kèm `debugCode` 6 số (sandbox), console backend in `[SMS -> 84901234567] Ma OTP: ...` | [ ] | |
| 5f.2 | Xin lại mã ngay cho cùng SĐT | `429 RATE_LIMITED` kèm `details.retryAfter` ≤ 60 (cooldown theo SĐT) | [ ] | |
| 5f.3 | Xin mã cho SĐT seed `84901234567` (đã đăng ký) | `409 PHONE_ALREADY_EXISTS` | [ ] | |
| 5f.4 | Xin mã với `phone` sai (`12345`) | `400 VALIDATION_ERROR` | [ ] | |
| 5f.5 | `POST /api/auth/register` với SĐT + `otpCode` của 5f.1, không gửi `email` | `201`, response `phone: "84901234567"` (chuẩn hóa E.164), `email: null`, có `accountNumber` | [ ] | |
| 5f.6 | Đăng ký lại đúng SĐT vừa đăng ký ở 5f.5 (xin mã mới sẽ `409`, dùng mã cũ đã consumed) | `400 OTP_INVALID` (mã sai) hoặc `409 PHONE_ALREADY_EXISTS` | [ ] | |
| 5f.7 | Đăng ký SĐT mới nhưng nhập sai `otpCode` 5 lần | 4 lần đầu `400 OTP_INVALID`, lần 5 `423 OTP_ATTEMPTS_EXCEEDED`, không có `details.retryAfter` | [ ] | |
| 5f.8 | `docker compose exec db psql -U bank -d banking -c "UPDATE otp_codes SET expires_at = now() - interval '1 minute' WHERE phone = '...';"` rồi đăng ký với đúng mã | `400 OTP_INVALID` (mã hết hạn) | [ ] | |
| 5f.9 | Auditor `GET /api/audit-logs?action=auth_otp_failed` | Có dòng kèm `metadata.reason` = `max_attempts` cho SĐT của 5f.7, không có mã OTP trong metadata | [ ] | |
| 5f.10 | Đặt `SMS_PROVIDER=sns` (provider chưa có adapter) rồi khởi động backend | Backend không khởi động, log lỗi rõ ràng (fail-fast, không tưởng rằng đã gửi SMS) | [ ] | Làm xong nhớ trả `SMS_PROVIDER=console` |

## 5g. Đăng nhập bằng email hoặc số điện thoại (F12, làm bằng Swagger)

| # | Thao tác | Kết quả mong đợi | Đạt | Ghi chú |
|---|---|---|---|---|
| 5g.1 | Đăng nhập staff `operator@bank.local` + `Staff@123` (field `identifier`) | `200` có `accessToken`, `/auth/me` trả `phone: null` | [ ] | |
| 5g.2 | Đăng nhập khách seed `0901234567` + `Password@123` | `200`, `/auth/me` trả `phone: "84901234567"` (đã chuẩn hóa) | [ ] | |
| 5g.3 | Đăng nhập `+84901234567` và `84 901 234 567` | Cùng `200` — mọi định dạng là một tài khoản | [ ] | |
| 5g.4 | Sai mật khẩu | `401 INVALID_CREDENTIALS` message "Email, số điện thoại hoặc mật khẩu không đúng" | [ ] | |
| 5g.5 | Sai mật khẩu 5 lần bằng SĐT (trộn định dạng `090...` và `+84...`) | Lần 6 (đúng mật khẩu) vẫn `423 LOGIN_TEMPORARILY_LOCKED` — đổi định dạng không né khóa | [ ] | |
| 5g.6 | Auditor `GET /api/audit-logs?action=auth_login_locked` | `metadata.identifier` là SĐT đã chuẩn hóa (không còn khóa `metadata.email`) | [ ] | |
| 5g.7 | Đăng nhập identifier `ab` (2 ký tự) | `400 VALIDATION_ERROR` (identifier tối thiểu 3 ký tự) | [ ] | |

## 5h. Operator nạp tiền mô phỏng (làm bằng Swagger)

Lấy `id` tài khoản khách từ API tra cứu (`GET /api/operator/accounts?accountNumber=`), đăng nhập bằng `operator@bank.local`.

| # | Thao tác | Kết quả mong đợi | Đạt | Ghi chú |
|---|---|---|---|---|
| 5h.1 | `POST /api/operator/accounts/:id/deposit` với `{"amount":"500000.00","content":"Nạp demo"}`, header `Idempotency-Key` | `201` có `transactionId`, `accountNumber`, `balance` tăng đúng 500.000 | [ ] | |
| 5h.2 | Gửi lại đúng key, đúng body | Trả đúng response cũ, số dư không đổi, chỉ 1 giao dịch | [ ] | |
| 5h.3 | Gửi lại đúng key, đổi `content` | `409 IDEMPOTENCY_CONFLICT` | [ ] | |
| 5h.4 | Bỏ header `Idempotency-Key` | `400 IDEMPOTENCY_KEY_REQUIRED` | [ ] | |
| 5h.5 | `amount` `"-1.00"`, `"abc"`, `"0.00"` | `400 VALIDATION_ERROR` | [ ] | |
| 5h.6 | Nạp vào tài khoản quỹ (id của `000000000000`) | `422 CANNOT_MODIFY_SYSTEM_ACCOUNT` | [ ] | |
| 5h.7 | Khóa tài khoản của An rồi nạp | `422 TARGET_ACCOUNT_NOT_ACTIVE`; mở lại thì nạp được | [ ] | |
| 5h.8 | Customer gọi API này | `403 FORBIDDEN` | [ ] | |
| 5h.9 | Auditor gọi API này | `403 FORBIDDEN` | [ ] | |
| 5h.10 | `SELECT sum(balance) FROM accounts;` sau vài lần nạp | Vẫn `0.00` (quỹ trừ đúng bằng khách cộng) | [ ] | |
| 5h.11 | Auditor `GET /api/audit-logs?action=deposit_completed` | Có dòng kèm `metadata.amount`, `metadata.accountNumber` | [ ] | |
| 5h.12 | Nạp `1000000000.01`, rồi nạp `1000000000.00` | Lần đầu `400 AMOUNT_LIMIT_EXCEEDED`, số dư không đổi; lần sau `201` | [ ] | |

## 6. Toàn vẹn dữ liệu và kỹ thuật

Chạy bằng `docker compose exec db psql -U bank -d banking -c "<câu SQL>"`.

| # | Kiểm tra | Kết quả mong đợi | Đạt | Ghi chú |
|---|---|---|---|---|
| 6.1 | `SELECT sum(balance) FROM accounts;` | `0.00` | [ ] | |
| 6.2 | Mỗi giao dịch có đúng 2 dòng sổ cái: `SELECT count(*) FROM transactions t WHERE (SELECT count(*) FROM ledger_entries l WHERE l.transaction_id = t.id) <> 2;` | `0` | [ ] | |
| 6.3 | `DELETE FROM ledger_entries;` bằng user `bank` | Bị trigger chặn | [ ] | |
| 6.4 | `UPDATE audit_logs SET action = 'sua_log';` bằng user `bank` | Bị trigger chặn (append-only, F2) | [ ] | |
| 6.5 | Đăng nhập backend bằng `bank_app` rồi `UPDATE audit_logs` | Lỗi `permission denied` ngay ở tầng phân quyền | [ ] | |
| 6.4 | CI trên `main` | Xanh cả 2 job | [ ] | |
| 6.5 | Trong `backend/`: `npm run test:e2e` | Đạt hết, gồm rollback và chuyển tiền đồng thời | [ ] | |

Gửi trùng key cho mục 3.8 (thay `<token>` lấy từ đăng nhập, `<id>` lấy từ `GET /api/accounts/me`):

```bash
for i in 1 2; do
  curl -s http://localhost:3000/api/transactions/transfer \
    -H "Authorization: Bearer <token>" -H "Idempotency-Key: test-trung-key-1" \
    -H "Content-Type: application/json" \
    -d '{"fromAccountId":"<id>","toAccountNumber":"100000000002","amount":"1000"}'; echo
done
```

## 7. Tổng kết

| Tiêu chí hoàn thành Phase 1 | Đạt |
|---|---|
| 6 tính năng core chạy đúng: đăng ký, đăng nhập, số dư, chuyển khoản, lịch sử, đăng xuất | [ ] |
| Có test chứng minh chuyển tiền lỗi thì rollback | [ ] |
| Chạy được bằng một lệnh `docker compose up` | [ ] |
| Có seed data, Swagger, README, `.env.example` | [ ] |
| CI báo thành công | [ ] |
| Đã deploy được lên cloud | [ ] |
