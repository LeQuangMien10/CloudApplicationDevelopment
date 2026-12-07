# ADR-007: Hàng đợi bằng bảng outbox trong PostgreSQL

- Trạng thái: Đã chốt trong họp 03/11/2026, TV3 bổ sung phần triển khai khi làm F5 (28/11/2026)
- Ngày: 03/11/2026
- Người viết: TV1 viết bản nháp, TV3 hoàn thiện

## Bối cảnh

Chuyển tiền thành công cần báo cho worker để chạy luật phát hiện bất thường (ADR 003). Sự kiện không được mất khi backend chết ngay sau commit, và worker xử lý trùng không được tạo cảnh báo trùng. Bản thiết kế đầu chọn Redis và BullMQ.

## Các phương án

1. **Redis và BullMQ:** đẩy job sau khi commit.
2. **Bảng outbox trong PostgreSQL:** ghi sự kiện vào `outbox_events` trong cùng transaction với chuyển tiền, worker đọc bằng `SELECT ... FOR UPDATE SKIP LOCKED`.
3. **Kafka hoặc SQS.**

## Quyết định

Chọn phương án 2.

## Lý do

- Sự kiện ghi cùng transaction với chuyển tiền: commit thì có sự kiện, rollback thì không. Với phương án 1, backend chết giữa lúc commit và lúc đẩy job thì mất sự kiện, nên vẫn phải có outbox.
- Không thêm thành phần nào để vận hành, backup, giám sát.
- Tải nhỏ (khoảng 10.000 giao dịch mỗi ngày), PostgreSQL thừa sức.

## Triển khai (F5)

Chi tiết vận hành xem mục "Outbox" và "Worker xử lý outbox" trong [database.md](../database.md).

- **Ghi sự kiện:** `OutboxService.enqueue(manager, ...)` trong transaction chuyển khoản. Payload chỉ chứa id và số tiền đã chuẩn hóa, không có mốc thời gian: handler đọc `transactions.created_at` và so sánh trong SQL.
- **Mỗi sự kiện một transaction:** lấy sự kiện, chạy handler, đánh dấu `done` rồi commit. Kết quả của handler và trạng thái `done` không thể lệch nhau. Không lấy cả lô trong một transaction, vì một sự kiện lỗi sẽ kéo cả lô rollback.
- **Thử lại:** handler lỗi thì rollback, ghi lần lỗi ở transaction riêng với backoff lũy thừa (5 giây gấp đôi, tối đa 10 phút), lần thứ 5 thì `failed`. Không bắt lỗi trong transaction đầu, vì PostgreSQL đã hủy transaction đó.
- **Chỉ lấy loại đã có handler:** loại chưa có handler giữ `pending`. Nhờ vậy worker merge được trước F6 mà không làm hỏng sự kiện chuyển khoản.
- **Process riêng** `node dist/worker.js` dùng `WorkerModule`, không mở HTTP. Tắt bằng `SIGTERM` thì chờ sự kiện đang chạy xong rồi mới đóng kết nối.

## Đánh đổi

- Worker phải hỏi DB định kỳ, cảnh báo trễ vài giây (mặc định poll mỗi 2 giây). Chấp nhận được (ADR 003). Khi tồn đọng nhiều, worker poll liên tục không nghỉ cho tới khi hết.
- Bảng outbox lớn dần, cần dọn các sự kiện đã xử lý. `banking_app` chưa có `DELETE`, việc dọn làm sau.
- Mỗi sự kiện tốn một transaction. Với tải khoảng 10.000 giao dịch mỗi ngày thì không đáng kể.
- `attempts` chỉ tăng khi handler ném lỗi. Sự kiện làm worker chết hẳn sẽ được lấy lại mãi, phải đánh dấu `failed` bằng tay.
- Rate limit (F9) không dùng Redis được nữa, phải đếm trong bộ nhớ backend. Đúng khi chạy một bản backend; nếu chạy nhiều bản thì phải cân nhắc lại.
