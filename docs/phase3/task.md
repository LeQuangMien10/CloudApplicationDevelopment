# Phase 3: công việc

| Mã | Việc | Phụ trách | Tuần | Tình trạng |
|---|---|---|---|---|
| F11 | Migration `users.phone` + `otp_codes`, SmsSender, OTP request/verify, đăng ký bằng SĐT, seed, unit + e2e | TV2 | 13 | Xong (#28) |
| F12 | Login `identifier` (SĐT hoặc email), khóa/throttle mở rộng theo identifier, `/me` có `phone`, tách helper e2e đăng ký dùng chung, unit + e2e | TV2 | 13 | Xong (#30) |
| | Màn hình đăng ký 2 bước (SĐT → OTP → mật khẩu), đăng nhập nhãn "Email hoặc SĐT" | TV4 | 13 | Xong (#34) |

Đã merge đủ #25, #27, #28, #30, #34. Thứ tự merge đã dùng: ~~F11 trước F12~~ (cả hai backend đã code xong) → **PR #25 (đặc tả, đã merge) → #27 → #28 (F11) → #30 (F12)**. Màn hình frontend của TV4 phải ship cùng đợt (hoặc trước) merge của #28/#30: F11 break form đăng ký email đang có, F12 đổi field `email` → `identifier` ở form đăng nhập — backend merge mà frontend chưa đổi thì luồng đăng ký/đăng nhập vỡ.

Mỗi PR code phải cập nhật kèm theo đúng quy ước repo: [api.md](../api.md) (bảng endpoint, ví dụ request/response, bảng lỗi mới: `OTP_INVALID`, `OTP_ATTEMPTS_EXCEEDED`, `PHONE_ALREADY_EXISTS`, message `INVALID_CREDENTIALS` mới), [database.md](../database.md) (`users.phone`, `email` nullable, bảng `otp_codes`), [kiem-thu-phase-1.md](../phase1/kiem-thu-phase-1.md) (F11 mục 5f, F12 mục 5g; 5d, 5e đã là của Issue #11 và F9), [threat-model.md](../threat-model.md) (rủi ro OTP ở mục 9 của [design.md](design.md)), [frs/README.md](../frs/README.md) (UC1: đăng ký và đăng nhập đổi sang SĐT/identifier, phá quy tắc email bắt buộc hiện hành một cách có chủ đích) và `.env.example` ở gốc repo.

Docs trong thư mục này đã chốt trước khi code; nếu làm lệch thì sửa lại qua PR docs riêng, không sửa kèm PR code.

## F13: Thông báo chuyển tiền realtime và hộp thông báo

Thiết kế: [ADR 009](../adr/009-thong-bao-realtime-sse-pg-notify.md). API: mục "API thông báo" trong [api.md](../api.md). Bảng: mục "Thông báo" trong [database.md](../database.md). Sơ đồ: [sequence-chuyen-tien.md](../sequence-chuyen-tien.md).

**Hoãn (09/12/2026):** PR 2 đến PR 4 không kịp trước hạn nộp đồ án. F13 đưa vào phần hướng phát triển của báo cáo và slide, thiết kế giữ nguyên ở ADR 009.

| PR | Việc | Phụ trách | Review thêm | Tình trạng |
|---|---|---|---|---|
| 1 | Docs: ADR 009, api.md, database.md, sequence, kiến trúc, threat model | TV3 | Cả nhóm duyệt thiết kế | Xong (#48) |
| 2 | Backend `notifications/`: migration `CreateNotifications` (GRANT `SELECT, INSERT, UPDATE (read_at)`), entity, API danh sách và đánh dấu đã đọc, `NotificationsListener` (`LISTEN`, kết nối lại, `resync`), stream SSE (heartbeat, đóng khi token tới `exp`, giới hạn 5 stream), `.env.example`, unit + e2e | TV3 | | Hoãn |
| 3 | Nối vào luồng tiền: `TransactionsService.transfer()` và `DepositService` ghi thông báo và `pg_notify` trong transaction. E2e: người nhận nhận đúng, user khác không nhận, `failed` và replay idempotency không tạo thông báo. Chạy lại k6 so p95 với [ket-qua-load-test.md](../phase2/ket-qua-load-test.md) | TV3 | TV2 (`DepositService`) | Hoãn |
| 4 | Frontend: client SSE bằng `fetch`, store, chuông và hộp thông báo trên Navbar, toast, Dashboard, Chuyển khoản và Lịch sử cập nhật số dư tức thì. Kiểm tra nginx và Caddy không buffer stream. Thêm bước kiểm thử và cập nhật [ma-tran-endpoint-vai-tro.md](../ma-tran-endpoint-vai-tro.md) | TV3 | TV4 (frontend), TV5 (nginx, Caddy) | Hoãn |

Thứ tự merge: 1 → 2 → 3 → 4. PR 2 merge trước PR 3 vẫn an toàn: chưa có ai ghi thông báo, stream chỉ gửi `: ping`.
