# Phase Cloud: công việc

Phụ trách: TV5, TV1 hỗ trợ load test và chi phí.

| Việc | Tuần | Tình trạng |
|---|---|---|
| Health check, Dockerfile backend, compose, CI backend | 5 | Xong (#3) |
| Dockerfile frontend, service frontend trong compose, job CI frontend | 6 | Xong (#13) |
| EC2, Caddy HTTPS | 6 | Xong |
| Cảnh báo ngân sách | 6 | Bỏ qua: tài khoản AWS đăng nhập qua Google do tổ chức quản lý |
| Tự động deploy khi merge `main` | 6 | Xong code (#20), chờ cấu hình secret |
| Service `worker` trong compose | 8 | Xong |
| Service `scoring` trong compose (ai.md mục 12 bước 6) | 11 | Xong ở local, chờ đo RAM trên EC2 |
| Tách bước migration, secret ngoài repo | 9 | Chưa làm |
| Backup DB, diễn tập khôi phục | 9 | Script xong, đã diễn tập ở local. Chờ S3, cron và diễn tập trên EC2 |
| Terraform | 9 | Chưa làm |
| Dashboard, SLO | 10 | Xong ở local (`/api/metrics`, Prometheus, Grafana, `slo.md`). Chờ bật trên EC2, UptimeRobot |
| Load test, kịch bản kill container | 10 | Script xong (`loadtest/`, `infra/chaos.sh`, `khoi-phuc.md`). Chờ chạy trên EC2 cùng Miền |
| Mô hình chi phí | 12 | Chưa làm |
