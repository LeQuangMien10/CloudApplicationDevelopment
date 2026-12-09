# ADR-009: Thông báo realtime bằng SSE và PostgreSQL LISTEN/NOTIFY

- Trạng thái: Hoãn, hướng phát triển. Không kịp làm trước hạn nộp đồ án, chưa có code
- Ngày: 08/12/2026
- Người viết: TV3

## Bối cảnh

Chuyển khoản thành công thì chỉ người gửi thấy số dư mới, lấy từ `newBalance` trong response. Người nhận và các tab khác của người gửi chỉ thấy số dư mới khi tải lại trang: Dashboard và Lịch sử chỉ gọi `/accounts/me`, `/transactions` một lần lúc mở. Không ai được báo là vừa có tiền vào, kể cả khi operator nạp tiền.

Cần hai thứ (F13):
1. **Realtime:** người nhận thấy thông báo và số dư mới trong khoảng 1 giây, không cần tải lại.
2. **Hộp thông báo:** thông báo được lưu lại, có đếm chưa đọc, đánh dấu đã đọc. Ai offline lúc có tiền vào thì lần sau mở app vẫn thấy.

Ràng buộc:
- Server chỉ cần đẩy một chiều xuống client.
- Thông báo chỉ được gửi khi tiền **đã commit**. Transaction rollback mà người nhận vẫn thấy "+500.000đ" là sai nghiêm trọng.
- Worker không có HTTP, outbox poll mỗi 2 giây (ADR 007), nên không đẩy được xuống client và chậm.
- Hạ tầng hiện có: Caddy → nginx → backend trên một máy EC2 (ADR 006). Không muốn thêm thành phần mới như Redis.
- Token JWT để trong header `Authorization`, hạn 15 phút, mỗi request đều kiểm tra trạng thái user trong DB.

## Các phương án

**Kênh tới client:**
1. **Polling:** client hỏi `/accounts/me` mỗi vài giây. Đơn giản nhưng trễ, và mỗi tab mở sinh tải đều đặn lên DB.
2. **WebSocket** (socket.io): hai chiều, phải thêm thư viện cho cả backend lẫn frontend, cấu hình upgrade ở nginx.
3. **Server-Sent Events:** HTTP thường, một chiều, NestJS có sẵn `@Sse()`.

**Nguồn sự kiện tới các kết nối SSE:**
- A. **EventEmitter trong process:** phát sau `commitTransaction()`. Chỉ đúng khi chạy một bản backend. Backend chết giữa lúc commit và lúc phát thì mất sự kiện.
- B. **Outbox và worker:** trễ theo chu kỳ poll, và worker vẫn cần một kênh để báo cho backend.
- C. **`pg_notify` trong transaction:** PostgreSQL chỉ gửi NOTIFY khi transaction commit; rollback thì không gửi. Backend giữ một kết nối `LISTEN` rồi chuyển tiếp tới các stream.

## Quyết định

Chọn **SSE (3)** và **`pg_notify` trong transaction (C)**. Thông báo của hộp thông báo lưu vào bảng `notifications`, ghi trong cùng transaction với chuyển khoản hoặc nạp tiền.

## Thiết kế

**Ghi, trong transaction của chuyển khoản hoặc nạp tiền, ngay trước commit:**
1. `INSERT notifications ... ON CONFLICT DO NOTHING` cho người nhận (unique `(transaction_id, user_id, type)`).
2. `SELECT pg_notify('notifications', <json>)`: một lần cho người nhận (sự kiện `notification` và `balance`), một lần cho người gửi (chỉ `balance`, không có dòng trong hộp thông báo).

Cả hai bước làm qua `NotificationsService` nhận `manager` của transaction, giống `AuditService.log` và `OutboxService.enqueue`. Lưu giao dịch `failed` và gửi lại cùng `Idempotency-Key` thì không ghi gì.

**Phát:** `NotificationsListener` mở một kết nối `pg` riêng (user `bank_app`), chạy `LISTEN notifications`, rồi chuyển từng sự kiện tới các stream đang mở của đúng `userId`. Tất cả stream dùng chung kết nối này, không chiếm kết nối trong pool của TypeORM. Mất kết nối thì kết nối lại có backoff, rồi gửi `resync` tới mọi stream, vì NOTIFY phát ra lúc mất kết nối không được giữ lại.

**Stream:** `GET /api/notifications/stream`, `JwtAuthGuard`.
- Frontend đọc bằng `fetch` và gửi header `Authorization`, **không đưa token lên query string**. Token trên URL sẽ nằm trong access log của Caddy và nginx.
- Server gửi heartbeat mỗi 25 giây, đặt header `X-Accel-Buffering: no` để nginx không buffer.
- Server **tự đóng stream khi token tới `exp`**. Client kết nối lại bằng token hiện tại. Nhờ vậy user bị khóa hoặc token hết hạn không nhận tiếp sự kiện quá 15 phút, giống giới hạn của request thường.
- Mỗi user tối đa `NOTIFICATIONS_MAX_STREAMS_PER_USER` stream (mặc định 5). Stream thứ 6 nhận `429`.

**Không replay.** Mỗi lần kết nối, kết nối lại, hoặc nhận `resync`, client tải lại `/accounts/me`, lịch sử và hộp thông báo. Sự kiện lỡ lúc mất mạng không làm số dư hiển thị sai; thông báo vẫn còn trong bảng.

## Lý do

- **Chỉ thông báo tiền đã commit**, do PostgreSQL bảo đảm chứ không phải code ứng dụng. Cùng lý lẽ với outbox ở ADR 007: commit thì có, rollback thì không.
- Không thêm thành phần mới. `LISTEN/NOTIFY` không cần `GRANT`.
- Nếu sau này chạy nhiều bản backend, mỗi bản tự `LISTEN` nên không cần sửa gì (phương án A thì phải sửa). Worker cũng gọi `pg_notify` được, ví dụ báo operator khi có cờ gian lận.
- SSE đi qua proxy như một request HTTP thường, không cần upgrade, không thêm thư viện ở backend. Trình duyệt chỉ cần nhận, không cần gửi lên.
- Đọc stream bằng `fetch` thì giữ nguyên `JwtAuthGuard`. `EventSource` không gửi được header nên buộc phải để token trên URL hoặc thêm cơ chế vé tạm.

## Đánh đổi

- Mỗi tab mở giữ một kết nối HTTP lâu dài tới backend. Ở quy mô đồ án thì không đáng kể. Có giới hạn số stream mỗi user.
- Chuyển khoản thêm một `INSERT` và hai lệnh `pg_notify` trong transaction. Cần chạy lại load test k6 để xác nhận p95 vẫn đạt SRS.
- NOTIFY không bền vững: listener mất kết nối thì sự kiện trong lúc đó mất. Bù lại bằng `resync` và việc client tải lại. Thông báo trong hộp vẫn đủ vì nằm trong bảng.
- Payload NOTIFY tối đa 8000 byte. Payload chỉ chứa id và vài trường hiển thị, nên còn cách xa giới hạn.
- `notifications` lớn dần. `banking_app` không có `DELETE`; việc dọn để sau, giống `outbox_events`.
- Đánh dấu đã đọc không ghi audit log: đây không phải thao tác nghiệp vụ, ghi vào thì `audit_logs` toàn dòng vô nghĩa.
- Stream bị đóng mỗi 15 phút (theo `exp` của token), client phải kết nối lại. Chấp nhận để giữ đúng tính chất thu hồi token của threat-model rủi ro 2.
- `pg_notify` trong transaction làm các commit phải xếp hàng. Lúc commit, transaction có NOTIFY phải lấy một khóa chung cho cả cluster và giữ tới khi ghi WAL xong, trong khi vẫn đang khóa dòng của hai tài khoản. Thông lượng chuyển khoản khi đó bị giới hạn khoảng 1 chia cho thời gian một commit. Nếu k6 cho thấy p95 tăng rõ, gọi `pg_notify` ngay sau commit bằng một câu riêng: vẫn chỉ báo tiền đã commit, đổi lại backend chết giữa hai bước thì mất sự kiện realtime, thông báo vẫn còn trong bảng. Tài liệu của PostgreSQL không nhắc tới khóa này ([báo cáo thiếu docs](https://www.postgresql.org/message-id/175222328116.3157497.2260121997954044239@wrigleys.postgresql.org)).
