# Phase Cloud: công việc

Phụ trách: TV5, TV1 hỗ trợ load test và chi phí.

| Việc | Tuần | Tình trạng |
|---|---|---|
| Health check, Dockerfile backend, compose, CI backend | 5 | Xong (#3) |
| Dockerfile frontend, service frontend trong compose, job CI frontend | 6 | Xong (#13) |
| EC2, Caddy HTTPS | 6 | Xong |
| Cảnh báo ngân sách | 6 | Bỏ qua: tài khoản AWS đăng nhập qua Google do tổ chức quản lý |
| Tự động deploy khi merge `main` | 6 | Xong (#20): deploy khi CI trên `main` xanh, secret trong environment `production` |
| Service `worker` trong compose | 8 | Xong (#42) |
| Service `scoring` trong compose (ai.md mục 12 bước 6) | 11 | Xong (#44). RAM khoảng 100 MiB lúc không có tải (đo trên EC2: 31 MiB trong RAM, 71 MiB trong swap) |
| Tách bước migration, secret ngoài repo | 9 | Code xong: service `migrate`, backend/worker không có credential owner; secret trong SSM (`infra/secrets.sh`), `infra/check-env.sh` chặn deploy khi còn giá trị dev. Trên EC2 (09/12): đã tạo role `banking-ec2-backup` (chỉ đọc `/banking/prod/*`), đẩy secret lên SSM, bật `SECRETS_SOURCE=ssm`, `check-env` ok |
| Backup DB, diễn tập khôi phục | 9 | Script xong, đã diễn tập ở local. Role `banking-ec2-backup` đã gắn vào EC2 (09/12); bucket `insecurebanking-backup-<account id>` đã tạo bằng Terraform (09/12). Chờ đặt `BACKUP_S3_BUCKET`, cron và diễn tập trên EC2 |
| Terraform | 9 | Xong (09/12): import hạ tầng đang chạy trong AWS CloudShell (13 tài nguyên), tạo bucket backup, 0 tài nguyên bị xóa/thay; `terraform plan` không còn thay đổi. State giữ ở máy TV5, không commit |
| Dashboard, SLO | 10 | Xong ở local (`/api/metrics`, Prometheus, Grafana, `slo.md`). Chờ bật trên EC2, UptimeRobot |
| Load test, kịch bản kill container | 10 | Load test k6 đo ở local xong ([ket-qua-load-test.md](../phase2/ket-qua-load-test.md)). Script chạy trên server (`backend/test/load/k6/remote/`) và kill container (`infra/chaos.sh`, `khoi-phuc.md`) xong, chờ chạy trên EC2 cùng Miền |
| Mô hình chi phí | 12 | Xong ([chi-phi.md](chi-phi.md)): mô hình khoảng 25 USD/tháng, Cost Explorer 0 USD (tài khoản tổ chức), 2 giao dịch trên production tháng 11. Còn cập nhật ngưỡng tải sau load test trên EC2 |
