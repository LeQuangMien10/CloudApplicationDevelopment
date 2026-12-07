# Kết quả load test

Kết quả việc "Load test with latency / error metrics" (SRS mục hiệu năng, tuần 10). Cách chạy xem [backend/README.md](../../backend/README.md#load-test-tải-đều-bằng-k6). Test nhất quán khi chuyển tiền đồng thời là việc riêng, xem [ket-qua-chuyen-tien-dong-thoi.md](ket-qua-chuyen-tien-dong-thoi.md).

**Mục tiêu trong [SRS](../srs/README.md):** 95% lệnh chuyển tiền xong dưới 300 ms, đọc dưới 200 ms, ở 60 request/giây (5 lần giờ cao điểm 12 request/giây). Đo ở 3 mức 1×, 5×, 10× và kịch bản nhiều người cùng chuyển vào một tài khoản.

**Kết luận ngắn:** đạt mục tiêu ở cả 3 mức với khoảng dư lớn (chuyển tiền p95 khoảng 50 ms ở 5×). Ngưỡng chịu tải của một instance backend trên máy dev khoảng 200 đến 215 request/giây. Điểm nghẽn là CPU của tiến trình Node (một luồng), không phải pool kết nối DB hay khóa dòng.

## 1. Cách đo

| | |
|---|---|
| Công cụ | k6 2.4 (chạy trong Docker), kịch bản `backend/test/load/k6/steady.js` |
| Kiểu tải | Tải mở (`constant-arrival-rate`): k6 gửi đúng số request mỗi giây dù server chậm, giống người dùng thật |
| Tỷ lệ request | 30% chuyển tiền, 40% xem số dư (`GET /accounts/me`), 30% xem lịch sử (`GET /transactions?limit=20`) |
| Dữ liệu | 42 tài khoản, mỗi tài khoản 100 triệu, tạo bằng `test/load/k6-prepare.ts`. Chuyển ngẫu nhiên 10.000đ đến 50.000đ giữa các tài khoản |
| Thời gian | 2 phút cho mức 1×, 5×, 10× và kịch bản tài khoản nóng. 1 phút cho các mức tìm ngưỡng |
| Máy | Intel Core i7-12650H (16 luồng), 23,7 GB RAM, Windows 11. Backend `node dist/main.js` (Node 24.16) chạy trực tiếp, PostgreSQL 16 trong Docker, cùng một máy với k6 |
| Cấu hình backend | Mặc định, pool TypeORM 10 kết nối, không chạy worker. `RATE_LIMIT_TRANSFER_PER_MIN` nới lên vì 42 user giả lập gánh tải của rất nhiều người dùng thật |
| CPU | Đo bằng thời gian CPU của tiến trình Node và cgroup của container PostgreSQL trong suốt lượt chạy, tính theo % một lõi |

## 2. Kết quả theo mức tải

| Mức | Request/giây đạt được | Lỗi | Chuyển tiền p50 / p95 / p99 (ms) | Đọc p50 / p95 / p99 (ms) | CPU Node | CPU PostgreSQL | Mục tiêu SRS |
|---|---|---|---|---|---|---|---|
| 1× (12/s) | 12 | 0% | 21 / 32 / 49 | 6 / 14 / 22 | 5% | 3% | Đạt |
| 5× (60/s) | 60 | 0% | 28 / 49 / 77 | 8 / 23 / 44 | 28% | 17% | Đạt |
| 10× (120/s) | 120 | 0% | 26 / 44 / 114 | 7 / 21 / 48 | 51% | 33% | Đạt |
| 5×, tài khoản nóng | 60 | 0% | 28 / 53 / 77 | 9 / 24 / 43 | 23% | 18% | Đạt |
| 200/s | 200 | 0% | 41 / 207 / 320 | 14 / 135 / 268 | 80% | 64% | Đạt, sát ngưỡng |
| 250/s | 216 | 0% | 3.030 / 4.970 / 5.124 | 3.580 / 6.988 / 7.394 | 94% | 76% | Không đạt |
| 300/s | 199 | 0% | 9.290 / 11.728 / 12.014 | 10.312 / 16.880 / 17.507 | 94% | 89% | Không đạt |

- **Kịch bản tài khoản nóng:** mọi lệnh chuyển dồn vào một tài khoản. Latency gần như bằng kịch bản chuyển ngẫu nhiên (p95 53 ms so với 49 ms), nên khóa dòng tài khoản không làm chậm đáng kể ở 5×.
- **Từ 250 request/giây:** server không theo kịp, request xếp hàng nên latency tăng lên hàng giây, k6 phải bỏ lượt (1.099 lượt ở 250/s, 3.823 lượt ở 300/s) vì hết người dùng ảo để gửi. Throughput dừng ở khoảng 200 đến 216 request/giây.
- **Nhất quán sau toàn bộ các lượt:** 30.061 lệnh chuyển tiền completed, tổng số dư toàn hệ thống bằng 0, không có deadlock.

## 3. Điểm nghẽn: CPU của Node

- CPU Node tăng gần tuyến tính theo tải (5%, 28%, 51%, 80%) rồi chạm trần khoảng 94% đến 99% một lõi đúng lúc throughput ngừng tăng. Node xử lý JavaScript trên một luồng, nên đây là giới hạn của một instance.
- PostgreSQL dùng 76% đến 89% **một lõi** trong khi máy có 16 luồng. PostgreSQL chạy mỗi kết nối một tiến trình nên chưa bị giới hạn.
- **Thử tăng pool lên 20 kết nối** ở 250 request/giây: throughput 217,5/s, bằng pool 10 (215,8/s), CPU Node 99%. Pool đã dùng hết 20 kết nối, nhưng không xử lý được thêm request nào. Như vậy tăng pool không giúp gì. Thí nghiệm này dùng bản build tạm thêm `extra.max`, không đổi code.
- Lượt pool 20 có 0,37% request lỗi, backend không ghi log lỗi nào. Chạy lại cùng cấu hình thì không có lỗi. Lỗi chỉ xảy ra khi tải đã vượt ngưỡng, nên không ảnh hưởng kết luận ở mức mục tiêu.

**Đối chiếu với test bắn dồn 1.000 lệnh** ([ket-qua-chuyen-tien-dong-thoi.md](ket-qua-chuyen-tien-dong-thoi.md)): file CSV lần chạy `20261207141744-e320` cho thấy lệnh xong gần đúng theo thứ tự gửi, đều khoảng 128 lệnh mỗi giây. Latency vài giây ở test đó là thời gian **xếp hàng** khi 1.000 lệnh tới cùng lúc, không phải thời gian xử lý một lệnh. Thêm hai chi tiết từ file đó:
- 2,4 giây đầu gần như không có lệnh nào xong: nhiều khả năng Node đang bận nhận và kiểm tra 1.000 request, khớp với giới hạn CPU một luồng ở trên.
- 144 lệnh thiếu số dư được gửi trong 250 ms đầu nhưng xong sau cùng (từ 9,2 giây): sau khi rollback, code xin kết nối mới để lưu giao dịch failed, nên lệnh xếp lại xuống cuối hàng chờ pool.

Kết luận của test bắn dồn rằng nghẽn ở pool chưa chính xác: thí nghiệm pool 20 ở trên cho thấy nghẽn ở CPU Node.

## 4. Đánh giá theo SRS

| Tiêu chí | Mục tiêu | Kết quả ở 5× (60/s) | Đánh giá |
|---|---|---|---|
| Chuyển tiền p95 | < 300 ms | 49 ms | Đạt, dư khoảng 6 lần |
| Đọc p95 | < 200 ms | 23 ms | Đạt, dư khoảng 8 lần |
| Tỷ lệ lỗi | < 1% | 0% | Đạt |
| Tài khoản nóng | Không có mục tiêu riêng | p95 53 ms | Đạt |
| Ngưỡng chịu tải một instance | | 200 đến 215 request/giây, khoảng 17 lần giờ cao điểm | |

**Khi cần nhiều hơn:** chạy thêm instance backend sau Caddy (API stateless, đã nêu trong SRS), hoặc dùng nhiều tiến trình Node trên cùng máy. Tăng pool kết nối không giúp.

## 5. Giới hạn của phép đo

- Đo trên máy dev, k6 và backend chạy cùng máy. EC2 có ít CPU hơn, nên ngưỡng chịu tải trên EC2 sẽ thấp hơn. Cần chạy lại trên EC2 sau khi deploy tự động (#20), từ máy bên ngoài, để có số có cả độ trễ mạng.
- Không chạy worker. Trên production, worker đọc outbox và chấm điểm gian lận cũng dùng DB, nên tải thật lên DB cao hơn một chút.
- Token tự ký, không đo đăng nhập. Đăng nhập dùng bcrypt cost 12 (khoảng 300 đến 400 ms CPU mỗi lần) và có rate limit 5 lần/phút theo IP, nên là luồng nặng nhất nhưng ít gặp.
- Mỗi mức chỉ chạy 1 đến 2 phút, chưa đo độ ổn định khi chạy lâu.
