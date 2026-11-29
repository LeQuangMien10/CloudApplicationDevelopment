# ADR-006: Deploy lên một máy EC2 chạy docker compose

- Trạng thái: Đã chốt trong họp 03/11/2026, TV5 bổ sung phần triển khai ngày 29/11/2026
- Ngày: 03/11/2026
- Người viết: TV1 viết bản nháp, TV5 hoàn thiện

## Bối cảnh

Bản thiết kế đầu (tháng 10) chọn ECS Fargate, RDS, S3 và CloudFront. Đến tuần 6 nhóm cần có bản chạy trên cloud càng sớm càng tốt, ngân sách nhỏ, chưa có credit cloud.

## Các phương án

1. **ECS Fargate, RDS, S3 và CloudFront:** dịch vụ managed, có dự phòng, backup có sẵn.
2. **Một máy EC2 chạy docker compose:** giống hệt môi trường local, Caddy làm HTTPS.
3. **Nền tảng PaaS** (Render, Railway): nhanh nhưng ít liên quan đến nội dung môn học về hạ tầng cloud.

## Quyết định

Chọn phương án 2 cho giai đoạn này. Chuyển dần sang phương án 1 khi có credit, bắt đầu với PostgreSQL sang RDS.

## Lý do

- `docker-compose.yml` đã chạy được ở local, nên deploy gần như không phải viết thêm cấu hình.
- Chi phí thấp: một máy nhỏ, có thể tắt khi không demo.
- Đề chấm thiết kế và khả năng giải thích, không chấm mức độ phức tạp của hạ tầng.

## Đánh đổi

- **Một máy là điểm lỗi duy nhất.** Máy chết thì toàn hệ thống ngừng. Đây là lý do mục tiêu sẵn sàng chỉ đặt 99,5%.
- Backup và mã hóa DB phải tự làm (pg_dump định kỳ lên S3, mã hóa ổ đĩa EBS). Với RDS thì có sẵn.
- Scale chỉ theo chiều dọc (máy lớn hơn).

## Triển khai

Phần này do TV5 bổ sung. Cách cài đặt từng bước nằm trong [infra/README.md](../../infra/README.md).

### Máy và vùng

| Thành phần | Lựa chọn | Lý do |
|---|---|---|
| Máy | EC2 `t3.small` (2 vCPU, 2GB RAM), Ubuntu 24.04 | Image được build ngay trên server. Máy 1GB RAM có thể hết RAM khi build frontend |
| Ổ đĩa | EBS gp3 20GB | Đủ cho image Docker và dữ liệu DB. `infra/deploy.sh` dọn image cũ sau mỗi lần deploy để ổ không đầy |
| Vùng | `ap-southeast-2` (Sydney) | Vùng của tài khoản AWS nhóm đang dùng |
| IP | Elastic IP `32.237.40.215` | IP không đổi khi stop rồi start máy, nên tên miền và secret của CI không phải sửa |
| Tên miền | `insecurebanking.duckdns.org` (DuckDNS, bản ghi A trỏ về Elastic IP) | Let's Encrypt không cấp chứng chỉ cho IP trần |
| Cổng mở ra ngoài | 80, 443 cho mọi nơi; 22 chỉ cho IP quản trị | Chỉ Caddy nhận kết nối từ ngoài. `db`, `backend`, `frontend` chỉ nghe ở `127.0.0.1` |

Trên máy có 4 container: `db` (PostgreSQL 16), `backend`, `frontend` (nginx) và `caddy`. Caddy lo HTTPS, tự xin và gia hạn chứng chỉ Let's Encrypt.

### Chi phí ước tính mỗi tháng

Đơn giá on-demand của vùng `ap-southeast-2`, tính 730 giờ mỗi tháng, chưa trừ free tier hay credit:

| Khoản | Đơn giá | Chạy 24/7 | Chỉ bật khi làm và demo (khoảng 60 giờ/tháng) |
|---|---|---|---|
| EC2 `t3.small` | khoảng $0,0264/giờ | khoảng $19,3 | khoảng $1,6 |
| EBS gp3 20GB | khoảng $0,096/GB-tháng | khoảng $1,9 | khoảng $1,9 (vẫn tính khi máy stop) |
| IPv4 public (Elastic IP) | $0,005/giờ | khoảng $3,7 | khoảng $3,7 (vẫn tính khi máy stop) |
| Dữ liệu ra Internet | 100GB đầu mỗi tháng miễn phí | khoảng $0 | khoảng $0 |
| **Tổng** | | **khoảng $25** | **khoảng $7** |

- Cách tiết kiệm chính là **stop máy khi không dùng**. Khi đó chỉ còn tốn EBS và Elastic IP.
- Hết môn thì terminate máy và **release Elastic IP**. IP không gắn vào máy nào vẫn bị tính tiền.
- GitHub Actions, Caddy, Let's Encrypt và DuckDNS đều miễn phí.
- Chưa đặt được cảnh báo ngân sách, vì tài khoản AWS đăng nhập qua Google do tổ chức quản lý. Nhóm tự xem trang Billing mỗi tuần.
- Đơn giá trên lấy theo bảng giá AWS và có thể thay đổi. Mô hình chi phí chi tiết làm ở tuần 12.

### Cập nhật bản mới

1. PR merge vào `main`, workflow **CI** chạy trên `main`.
2. CI xanh thì workflow **Deploy** (`.github/workflows/deploy.yml`) chạy. CI đỏ thì không deploy.
3. Deploy tạm mở cổng 22 cho IP của runner GitHub, SSH vào máy, đưa code về đúng commit vừa qua CI, rồi chạy `infra/deploy.sh` (`docker compose up -d --build`).
4. Migration tự chạy khi container backend khởi động.
5. Workflow gọi `https://<DOMAIN>/api/health` cho tới khi nhận `ok` (tối đa 150 giây), sau đó đóng cổng 22 lại, kể cả khi deploy lỗi.

Hai lần deploy không chạy cùng lúc. File `.env` trên server không nằm trong git nên không bị ghi đè. Khi cần chạy tay: `git pull && bash infra/deploy.sh`.

Đánh đổi:

- Container được thay tại chỗ, nên có vài giây đến vài chục giây không phục vụ được request. Mức này chấp nhận được với mục tiêu sẵn sàng 99,5%.
- **Chưa có rollback tự động.** Bản mới lỗi thì revert commit trên `main`, CI và Deploy sẽ chạy lại với bản cũ. Migration đã chạy thì phải revert migration bằng tay.
- Máy đang stop thì deploy báo đỏ ở bước SSH. Start máy rồi bấm *Re-run* là được.

### Backup

Hiện trạng: **chưa có backup tự động.** Dữ liệu DB nằm trong volume `pgdata` trên ổ EBS của máy. Trước khi thao tác có rủi ro (migration lớn, đổi máy), làm backup bằng tay:

```bash
docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > backup-$(date +%F).dump
```

Kế hoạch tuần 9:

- Chạy `pg_dump` định kỳ bằng cron trên server, mỗi ngày một bản, đẩy lên S3 có bật mã hóa. Giữ 7 bản gần nhất.
- Thêm snapshot EBS theo lịch bằng Data Lifecycle Manager để khôi phục được cả máy.
- Diễn tập khôi phục bằng `pg_restore` lên một DB trống, đo thời gian, rồi ghi RPO và RTO thực tế vào tài liệu.

Không chạy `docker compose down -v` trên server. Lệnh này xóa `pgdata` (toàn bộ dữ liệu) và `caddy_data` (chứng chỉ; Let's Encrypt giới hạn 5 lần cấp mỗi tuần cho một tên miền).
