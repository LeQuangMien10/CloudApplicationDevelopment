# Phase 3: công việc

| Mã | Việc | Phụ trách | Tuần | Tình trạng |
|---|---|---|---|---|
| F11 | Migration `users.phone` + `otp_codes`, SmsSender, OTP request/verify, đăng ký bằng SĐT, seed, unit + e2e | TV2 | 13 | Chưa làm |
| F12 | Login `identifier` (SĐT hoặc email), khóa/throttle mở rộng theo identifier, `/me` có `phone`, tách helper e2e đăng ký dùng chung, unit + e2e | TV2 | 13 | Chưa làm |
| | Màn hình đăng ký 2 bước (SĐT → OTP → mật khẩu), đăng nhập nhãn "Email hoặc SĐT" | TV4 | 13 | Chưa làm |

Thứ tự merge bắt buộc: **F9 → F11 → F12**. F11 tái dùng guard, bảng `login_attempts` và pattern 423/429 của F9 (đang chờ merge ở nhánh `feat/rate-limit-login-lockout`); F12 đụng tiếp `login_attempts` và helper e2e của F11.

Mỗi PR code phải cập nhật kèm theo đúng quy ước repo: [api.md](../api.md) (bảng endpoint, ví dụ request/response, bảng lỗi mới: `OTP_INVALID`, `OTP_ATTEMPTS_EXCEEDED`, `PHONE_ALREADY_EXISTS`, message `INVALID_CREDENTIALS` mới), [database.md](../database.md) (`users.phone`, `email` nullable, bảng `otp_codes`), [kiem-thu-phase-1.md](../phase1/kiem-thu-phase-1.md) (F11 mục 5f, F12 mục 5g; 5d, 5e đã là của Issue #11 và F9), threat-model.md (rủi ro OTP ở mục 9 của [design.md](design.md)) và `backend/.env.example`.

Docs trong thư mục này đã chốt trước khi code; nếu làm lệch thì sửa lại qua PR docs riêng, không sửa kèm PR code.
