# Phase 3: công việc

| Mã | Việc | Phụ trách | Tuần | Tình trạng |
|---|---|---|---|---|
| F11 | Migration `users.phone` + `otp_codes`, SmsSender, OTP request/verify, đăng ký bằng SĐT, seed, unit + e2e | TV2 | 13 | **Xong backend (PR #28)**, đã sửa theo review (race attempts song song, cooldown qua DB, migration 1761100000000). Merge cùng màn hình TV4 |
| F12 | Login `identifier` (SĐT hoặc email), khóa/throttle mở rộng theo identifier, `/me` có `phone`, tách helper e2e đăng ký dùng chung, unit + e2e | TV2 | 13 | **Xong backend (PR #30)**, xếp chồng trên nhánh #28, chờ review |
| | Màn hình đăng ký 2 bước (SĐT → OTP → mật khẩu), đăng nhập nhãn "Email hoặc SĐT" | TV4 | 13 | Chưa làm — **phải ship cùng đợt merge #28/#30** |

Thứ tự merge: ~~F11 trước F12~~ (cả hai backend đã code xong) → **PR #25 (đặc tả, đã merge) → #27 → #28 (F11) → #30 (F12)**. Màn hình frontend của TV4 phải ship cùng đợt (hoặc trước) merge của #28/#30: F11 break form đăng ký email đang có, F12 đổi field `email` → `identifier` ở form đăng nhập — backend merge mà frontend chưa đổi thì luồng đăng ký/đăng nhập vỡ.

Mỗi PR code phải cập nhật kèm theo đúng quy ước repo: [api.md](../api.md) (bảng endpoint, ví dụ request/response, bảng lỗi mới: `OTP_INVALID`, `OTP_ATTEMPTS_EXCEEDED`, `PHONE_ALREADY_EXISTS`, message `INVALID_CREDENTIALS` mới), [database.md](../database.md) (`users.phone`, `email` nullable, bảng `otp_codes`), [kiem-thu-phase-1.md](../phase1/kiem-thu-phase-1.md) (F11 mục 5f, F12 mục 5g; 5d, 5e đã là của Issue #11 và F9), [threat-model.md](../threat-model.md) (rủi ro OTP ở mục 9 của [design.md](design.md)), [frs/README.md](../frs/README.md) (UC1: đăng ký và đăng nhập đổi sang SĐT/identifier, phá quy tắc email bắt buộc hiện hành một cách có chủ đích) và `.env.example` ở gốc repo.

Docs trong thư mục này đã chốt trước khi code; nếu làm lệch thì sửa lại qua PR docs riêng, không sửa kèm PR code.
