# Kết quả test chuyển tiền đồng thời

Kết quả việc "Test 1.000 lệnh đồng thời" tuần 10. Cách chạy, kịch bản và 8 kiểm tra xem [backend/README.md](../../backend/README.md#test-chuyển-tiền-đồng-thời). File CSV, JSON gốc không commit, đã gửi TV1.

## Môi trường

| | |
|---|---|
| Máy | AMD Ryzen 7 6800H (16 luồng), 15,2 GB RAM, Windows 11 (win32 10.0.26300) |
| Backend | `node dist/main.js` chạy trực tiếp trên máy, Node 22.22.2, không chạy worker |
| Database | PostgreSQL 16 trong docker compose, cổng 5433. Pool TypeORM mặc định 10 kết nối |
| Script | `npm run load:concurrent`, gọi `http://127.0.0.1:3001` |

## 5 lần chạy

Mỗi lần 1.000 lệnh: 546 `cross`, 294 `hot`, 160 `insufficient`. Kết quả đúng là 856 completed, 144 failed.

| Lần | runId | Thời gian 1.000 lệnh | Lệnh/giây | p50 / p95 / p99 (ms) | Completed / failed | Deadlock trước / sau | Đối soát |
|---|---|---|---|---|---|---|---|
| 1 | `20261207141537-966c` | 9,8 s | 102 | 6.111 / 9.414 / 9.482 | 856 / 144 | 0 / 0 | ok |
| 2 | `20261207141602-f23c` | 12,3 s | 81 | 8.880 / 11.862 / 11.898 | 856 / 144 | 0 / 0 | ok |
| 3 | `20261207141631-0819` | 9,6 s | 105 | 6.069 / 9.230 / 9.274 | 856 / 144 | 0 / 0 | ok |
| 4 | `20261207141744-e320` | 9,7 s | 103 | 6.230 / 9.374 / 9.435 | 856 / 144 | 0 / 0 | ok |
| 5 | `20261207170223-b2ef` | 12,6 s | 79 | 7.734 / 12.236 / 12.360 | 856 / 144 | 0 / 0 | ok |

- Cả 5 lần đạt đủ 8 kiểm tra: tổng số dư bằng 0, không có số dư âm, không có lỗi nào ngoài `INSUFFICIENT_FUNDS` (14,4%).
- Lần 1 đến 4 chạy liên tiếp trên DB dev đã có dữ liệu. Lần 5 chạy ngay sau `npm run db:reset` và một lượt `npm run test:e2e`, trên code đã merge `main` mới nhất.
- Thời gian tính từ lúc gửi lệnh đầu tiên tới lúc nhận response cuối. Latency dao động khá nhiều giữa các lần (p50 từ 6,1 đến 8,9 giây) dù cùng máy, cùng kịch bản.

p50 theo kịch bản (ms):

| Lần | `cross` | `hot` | `insufficient` |
|---|---|---|---|
| 1 | 5.546 | 5.864 | 9.370 |
| 2 | 8.531 | 8.340 | 11.835 |
| 3 | 5.401 | 5.582 | 9.160 |
| 4 | 5.766 | 5.727 | 9.290 |
| 5 | 6.766 | 7.416 | 12.151 |

## Phát hiện

1. **Không có deadlock, tiền không mất, không sinh thêm.** Có chuyển hai chiều A↔B và 42 user cùng chuyển vào một tài khoản, nhưng cột `deadlocks` của `pg_stat_database` không đổi qua cả 5 lần, đối soát luôn `ok`.

2. **Latency cao chủ yếu do chờ pool kết nối DB, không phải chờ khóa dòng.**
   - `typeorm.config.ts` không đặt `extra.max`, nên pool chỉ có 10 kết nối. 1.000 lệnh tới gần như cùng lúc phải xếp hàng chờ kết nối.
   - `cross` và `hot` có p50 gần như bằng nhau ở 4/5 lần. Nếu nghẽn ở khóa dòng thì `hot`, nơi 294 lệnh tranh một tài khoản, phải chậm hơn rõ.
   - `insufficient` chậm nhất vì mỗi lệnh lỗi mở thêm một transaction để lưu giao dịch failed, nên giữ kết nối lâu hơn.
   - Đây là đợt bắn dồn 1.000 lệnh, khác với mục tiêu "p95 dưới 300 ms ở 60 request/giây" trong SRS, nên không so trực tiếp được. Việc chỉnh pool và đo ở tải đều thuộc phần phân tích của TV1.

3. **Gọi `localhost` thì hàng trăm lệnh hỏng `ETIMEDOUT` ở phía client.**
   - Lần thử `20261207141453-4684` gọi `http://localhost:3001`: 240 lệnh `NETWORK_ERROR:ETIMEDOUT`, DB chỉ có 654 completed + 106 failed = 760, đúng bằng số response nhận được. 240 lệnh hỏng không tới server.
   - Nguyên nhân: `localhost` có cả `::1` và `127.0.0.1`, Node chỉ cho mỗi địa chỉ 250 ms để kết nối, trong khi vòng gửi 1.000 lệnh chiếm event loop lâu hơn thế.
   - Script giờ luôn gọi `127.0.0.1`. Các lỗi kiểu này là lỗi của client test, không tính là lỗi của hệ thống.
