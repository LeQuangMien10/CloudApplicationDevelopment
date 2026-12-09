# SLO và giám sát

Phụ trách: TV5 Hiếu. Mục tiêu lấy từ [SRS](../srs/README.md) mục 1 và 5. Dashboard: Grafana "Banking: 4 golden signals và SLO" (cách mở: [infra/README.md](../../infra/README.md), mục "Giám sát").

## SLO

| SLI (đo cái gì) | SLO | Đo ở đâu | Cách tính |
|---|---|---|---|
| Độ trễ chuyển tiền | p95 < **300 ms** | Panel "p95 chuyển tiền" | `histogram_quantile(0.95, ...)` của `http_request_duration_seconds` với `POST /api/transactions/transfer`, cửa sổ 5 phút |
| Độ trễ đọc | p95 < **200 ms** | Panel "p95 đọc" | Như trên, mọi request `GET` trừ `/api/health` |
| Tỷ lệ lỗi | 5xx < **1%** số request | Panel "Tỷ lệ lỗi 5xx" | Số request 5xx chia tổng request, cửa sổ 5 phút. 4xx (sai dữ liệu, 401, 429) là lỗi phía khách, không tính |
| Sẵn sàng | **99,5%** mỗi tháng | UptimeRobot (từ Internet), panel "Backend up" | Tỷ lệ lần kiểm tra `GET https://<DOMAIN>/api/health` mỗi phút trả 200 |

Độ trễ đo **phía server** (từ lúc backend nhận request tới lúc trả xong), không gồm mạng giữa khách và server. Số k6 đo từ máy khách thì cao hơn, xem [backend/test/load/k6/remote/README.md](../../backend/test/load/k6/remote/README.md).

## Error budget

99,5% mỗi tháng nghĩa là được phép ngừng **khoảng 3,6 giờ/tháng** (30 ngày × 24 giờ × 0,5%), tức khoảng 50 phút mỗi tuần.

| Còn lại trong tháng | Việc làm |
|---|---|
| Trên 50% | Deploy bình thường |
| 0–50% | Chỉ deploy bản sửa lỗi, mỗi lần deploy phải có người theo dõi dashboard |
| Hết | Ngừng deploy tính năng mới tới tháng sau, ưu tiên sửa nguyên nhân gây ngừng |

## 4 golden signals trên dashboard

| Tín hiệu | Panel | Nguồn |
|---|---|---|
| Độ trễ (latency) | p95 theo route; p50, p95, p99 toàn hệ thống | Backend `GET /api/metrics`, histogram `http_request_duration_seconds{method, route, status_code}` |
| Lưu lượng (traffic) | Request mỗi giây theo route, theo mã trạng thái | Cùng histogram, `_count` |
| Lỗi (errors) | Tỷ lệ 5xx, 4xx; target còn sống | Cùng histogram, `up` |
| Mức tải (saturation) | RAM, CPU từng container; RAM, swap của máy; event loop lag; outbox tồn đọng | cAdvisor, node-exporter, metrics mặc định của Node, `banking_outbox_events`, `banking_outbox_oldest_pending_seconds` |

Nhãn `route` là mẫu đường dẫn (`/api/transactions/:id`), không phải URL thật, để số chuỗi thời gian không tăng theo số id.

## Phát hiện sự cố trong 5 phút (NFR "Quan sát được")

- **UptimeRobot**: kiểm tra `https://<DOMAIN>/api/health` mỗi phút, sau 2 lần lỗi liên tiếp gửi email cho nhóm. Cài đặt ở infra/README.md.
- **Trên dashboard** (người trực xem): p95 vượt đường SLO, tỷ lệ 5xx vượt 1%, target `up = 0`, outbox `pending` tăng đều cùng tuổi sự kiện cũ nhất (worker chết), swap tăng đều (thiếu RAM).

Chưa làm: cảnh báo tự động từ Prometheus (Alertmanager). Thêm Alertmanager tốn thêm RAM trên máy 2 GB; với quy mô demo, UptimeRobot cho phần sẵn sàng là đủ.
