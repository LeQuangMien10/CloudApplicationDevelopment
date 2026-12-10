# Infra

Phụ trách: **TV5 Hiếu**.

## Đã có (Phase 1)

| Thành phần | File | Ghi chú |
|---|---|---|
| Health check | `backend/src/health/health.controller.ts` | `GET /api/health` trả `{ status: 'ok', db: 'up' }`, DB lỗi thì trả 503 `DB_UNAVAILABLE` |
| Image backend | `backend/Dockerfile` | Multi-stage, `node:22-slim`. Chỉ start app (`node dist/main`) |
| Migration | service `migrate` | Cùng image backend, chạy migration và tạo/cập nhật DB user cho app (`create-app-user.js`) rồi thoát. Backend chờ service này xong (exit 0) mới khởi động. Chỉ `migrate` nhận credential owner (`DB_USER/DB_PASSWORD`), backend và worker bị xóa hai biến này. Migration lỗi: `docker compose logs migrate` |
| Image frontend | `frontend/Dockerfile`, `frontend/nginx.conf` | Build bằng Vite, phục vụ bằng nginx. nginx chuyển `/api/` sang `backend:3000`, nên frontend gọi API cùng địa chỉ, không cần CORS và không phải build lại khi IP server đổi |
| Chạy local | `docker-compose.yml` | Service `db`, `backend`, `worker`, `scoring`, `frontend`, `caddy`; giám sát (`prometheus`, `grafana`, `cadvisor`, `node-exporter`) trong profile `monitoring`. Backend chờ DB healthy rồi mới chạy |
| Worker | service `worker` | Cùng image với backend, chạy `node dist/worker.js`: xử lý outbox (F5), luật gian lận (F6), đối soát mỗi ngày và quét giao dịch treo (F7). Chờ backend healthy (migration xong, đã có `bank_app`) rồi mới chạy. Không mở cổng, tắt healthcheck HTTP của image |
| Chấm điểm AI | service `scoring` | Build từ `./ai` (FastAPI, Isolation Forest, model train lúc build), healthcheck có sẵn trong image. Không mở cổng, kể cả `127.0.0.1`: chỉ worker gọi `http://scoring:8000`. Worker cố ý không chờ `scoring` healthy, nên `docker compose stop scoring` thì worker vẫn chạy và gắn cờ bằng luật. RAM khoảng 100 MB |
| HTTPS | `infra/Caddyfile`, service `caddy` | Caddy đứng trước nginx, tự xin và gia hạn chứng chỉ Let's Encrypt cho `DOMAIN`, tự chuyển HTTP sang HTTPS. Chỉ Caddy mở cổng ra ngoài (80, 443), các service khác chỉ nghe ở `127.0.0.1` |
| CI | `.github/workflows/ci.yml` | Mỗi PR vào `main`: backend (lint, unit test, build, migration, e2e có Postgres), frontend (lint, build), build image Docker cả hai |
| CD | `.github/workflows/deploy.yml`, `infra/deploy.sh` | CI trên `main` xanh thì tự SSH vào EC2 và `docker compose up -d --build`, kiểm tra `/api/health` |

## Chạy bằng Docker

```bash
docker compose up -d --build                              # build và chạy db + backend + worker + scoring + frontend + caddy
docker compose run --rm migrate node dist/database/seed.js    # seed, chỉ chạy lần đầu
docker compose logs -f backend                            # xem log
docker compose logs -f worker                             # xem worker xử lý sự kiện, đối soát
docker compose down                                       # tắt (giữ dữ liệu)
docker compose down -v                                    # tắt và xóa dữ liệu DB
```

Không có `.env` vẫn chạy được, compose dùng giá trị mặc định cho dev. Trong container, backend luôn gọi DB qua `db:5432`, nên `DB_HOST` và `DB_PORT` trong `.env` chỉ dùng khi chạy backend trực tiếp trên máy.

Local: giao diện ở `https://localhost` (chứng chỉ tự ký, trình duyệt sẽ cảnh báo) hoặc `http://localhost:8080` (vào thẳng nginx).

## Deploy lên cloud

Cách làm: một máy EC2 Ubuntu chạy `docker compose`, giống như chạy local, Caddy lo HTTPS.

Đang chạy: `https://insecurebanking.duckdns.org` (EC2 ap-southeast-2, Elastic IP `32.237.40.215`).

1. Tạo EC2 Ubuntu 24.04, gắn **Elastic IP** để IP không đổi khi stop/start. Tạo domain (ví dụ DuckDNS) trỏ bản ghi A về Elastic IP. Let's Encrypt không cấp chứng chỉ cho IP trần nên bắt buộc có domain.
   Security group: cổng 22 chỉ cho IP quản trị, **80 và 443 (TCP) cho mọi nơi**, 443 UDP nếu muốn HTTP/3. Cổng 80 phải mở để Let's Encrypt xác minh domain. **Không mở 3000, 8080, 5433.**
2. Cài Docker:
   ```bash
   sudo apt update && sudo apt install -y docker.io docker-compose-v2 git
   sudo usermod -aG docker $USER   # đăng xuất rồi SSH lại
   ```
3. Lấy code và tạo `.env`:
   ```bash
   git clone https://github.com/LeQuangMien10/CloudApplicationDevelopment.git
   cd CloudApplicationDevelopment
   cp .env.example .env
   ```
   Bắt buộc đổi trong `.env`: `DB_PASSWORD` và `DB_APP_PASSWORD` (hai mật khẩu mạnh, khác nhau), `JWT_SECRET` (`openssl rand -hex 32`), `DOMAIN` (ví dụ `insecurebanking.duckdns.org`), `CORS_ORIGIN` (`https://<DOMAIN>`).
   Secret nên để trong SSM thay vì sửa tay (mục "Secret" bên dưới). `infra/check-env.sh` chặn deploy nếu `.env` còn giá trị dev.
4. Chạy và seed:
   ```bash
   docker compose up -d --build
   docker compose run --rm migrate node dist/database/seed.js
   docker compose logs -f caddy    # chờ dòng "certificate obtained successfully"
   ```
5. Kiểm tra: `curl -I http://<DOMAIN>` trả `308` chuyển sang https, `https://<DOMAIN>/api/health` trả `{"status":"ok","db":"up"}`, Swagger ở `https://<DOMAIN>/api/docs`.

Không xóa volume `caddy_data` (đừng dùng `docker compose down -v` trên server): nó chứa chứng chỉ, xóa đi thì Caddy phải xin lại, Let's Encrypt giới hạn 5 lần mỗi tuần cho cùng một domain.

Cập nhật bản mới: tự động khi merge vào `main` (mục dưới). Chạy tay: `git pull && bash infra/deploy.sh`. `deploy.sh` lấy secret từ SSM (nếu bật), kiểm tra `.env` bằng `infra/check-env.sh`, rồi `docker compose up`: service `migrate` chạy migration trước backend.

Hạ tầng AWS (EC2, Elastic IP, security group, IAM, S3, budget) viết bằng Terraform: [infra/terraform/README.md](terraform/README.md). Chi phí: [docs/phase-cloud/chi-phi.md](../docs/phase-cloud/chi-phi.md).

## Tự động deploy khi merge `main`

Workflow `.github/workflows/deploy.yml`:

1. PR merge vào `main` → workflow **CI** chạy trên `main`.
2. CI xanh → workflow **Deploy** chạy (CI đỏ thì không deploy). Chạy tay được ở tab Actions → Deploy → *Run workflow*.
3. Deploy tạm mở cổng 22 trong security group cho IP của runner GitHub, SSH vào Elastic IP, `git reset --hard <commit vừa qua CI>`, chạy `infra/deploy.sh` (`docker compose up -d --build`, dọn image cũ).
4. Gọi `https://<DOMAIN>/api/health` tới khi trả `ok` (tối đa 150 giây), sau đó đóng cổng 22 lại (kể cả khi lỗi).

Hai lần deploy không chạy cùng lúc. `.env` trên server không bị đụng tới vì không nằm trong git.

File cấu hình mount dạng file (`infra/Caddyfile`, `prometheus.yml`, ...): sửa nội dung thì `docker compose up -d` không tạo lại container và service không tự đọc lại file. `deploy.sh` đã tự reload Caddy; các service khác (ví dụ Prometheus) phải reload hoặc `docker compose restart <service>` bằng tay.

### Cài đặt một lần

**a. SSH key riêng cho CI** (không dùng lại file `.pem` của mình). Trên máy mình:

```bash
ssh-keygen -t ed25519 -N "" -C github-deploy -f deploy_key
ssh -i banking.pem ubuntu@32.237.40.215 "cat >> ~/.ssh/authorized_keys" < deploy_key.pub
ssh-keyscan -t ed25519 32.237.40.215     # lấy host key để ghim
```

**b. IAM user `github-deploy`** chỉ được thêm/xóa rule trên đúng security group của EC2. Tạo access key cho user này với policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": ["ec2:AuthorizeSecurityGroupIngress", "ec2:RevokeSecurityGroupIngress"],
    "Resource": "arn:aws:ec2:ap-southeast-2:<ACCOUNT_ID>:security-group/<SG_ID>"
  }]
}
```

**c. GitHub:** Settings → Environments → tạo environment `production` (có thể giới hạn *Deployment branches* là `main`), thêm:

| Loại | Tên | Giá trị |
|---|---|---|
| Secret | `EC2_HOST` | `32.237.40.215` |
| Secret | `EC2_SSH_KEY` | Nội dung file `deploy_key` (private key) |
| Secret | `EC2_KNOWN_HOSTS` | Dòng in ra từ `ssh-keyscan` ở bước a |
| Secret | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | Access key của `github-deploy` |
| Variable | `AWS_REGION` | `ap-southeast-2` |
| Variable | `EC2_SECURITY_GROUP_ID` | `sg-...` của EC2 |
| Variable | `DOMAIN` | `insecurebanking.duckdns.org` |
| Variable | `EC2_USER` (không bắt buộc) | Mặc định `ubuntu` |
| Variable | `APP_DIR` (không bắt buộc) | Mặc định `~/CloudApplicationDevelopment` |

Xong thì xóa `deploy_key` trên máy mình. Thử bằng *Run workflow* trước khi merge PR thật.

**Lưu ý:** EC2 phải đang chạy thì deploy mới thành công. Máy đang Stop thì job Deploy đỏ ở bước SSH, Start máy rồi bấm *Re-run*. Build image ngay trên server, `t3.small` (2GB RAM) đủ dùng, máy nhỏ hơn có thể hết RAM khi build frontend.

## Secret

Secret production (`DB_PASSWORD`, `DB_APP_PASSWORD`, `JWT_SECRET`, `GRAFANA_ADMIN_PASSWORD`) lưu trong **AWS SSM Parameter Store**, kiểu SecureString, dưới tiền tố `/banking/prod`. Secret không nằm trong repo và không phải gõ tay trên server.

| File | Việc |
|---|---|
| `infra/secrets.sh pull` | Chạy trên EC2. Đọc SSM bằng IAM role của máy, thay đúng các dòng secret trong `.env` (chmod 600), giữ nguyên cấu hình khác |
| `infra/secrets.sh push [file\|-]` | Chạy ở máy có quyền `ssm:PutParameter`. Đẩy secret từ file `.env` (hoặc stdin) lên SSM |
| `infra/check-env.sh` | Chặn deploy khi `.env` thiếu secret hoặc còn giá trị dev công khai: `bank_dev_password`, `dev-only-secret-change-me`. Cũng chặn khi `JWT_SECRET` ngắn hơn 32 ký tự, hai mật khẩu DB trùng nhau, `OTP_SANDBOX=true` hoặc `DOMAIN` trống |

`infra/deploy.sh` (cả khi GitHub Actions gọi) làm theo thứ tự:
1. Nếu `.env` có `SECRETS_SOURCE=ssm` thì chạy `secrets.sh pull`.
2. Chạy `check-env.sh`.
3. Chạy `docker compose up`.

Đọc SSM lỗi hoặc kiểm tra không đạt thì dừng, không deploy. Local không cần SSM: compose vẫn có giá trị mặc định cho dev.

EC2 chỉ có quyền **đọc** `/banking/prod/*` (policy trong `infra/terraform/iam.tf`), không ghi được.

### Chuyển server đang chạy sang SSM (một lần)

1. Thêm quyền đọc SSM cho role `banking-ec2-backup`: chạy `terraform apply` (xem [terraform/README.md](terraform/README.md)), hoặc thêm tay statement `ReadSecrets` trong `iam.tf` vào inline policy của role.
2. Trên máy mình (đã `aws configure` bằng IAM user có quyền SSM), đẩy secret **đang dùng** trên server lên SSM. Secret đi qua pipe, không ghi ra file:
   ```bash
   ssh -i banking.pem ubuntu@<Elastic IP> 'grep -E "^(DB_PASSWORD|DB_APP_PASSWORD|JWT_SECRET|GRAFANA_ADMIN_PASSWORD)=" ~/CloudApplicationDevelopment/.env' \
     | AWS_REGION=ap-southeast-2 bash infra/secrets.sh push -
   ```
3. Trên server: `sudo snap install aws-cli --classic` (nếu chưa có), thêm `SECRETS_SOURCE=ssm` vào `.env`, rồi chạy thử `bash infra/secrets.sh pull && bash infra/check-env.sh`.

**Đổi secret:** sửa giá trị trên SSM (Console hoặc `aws ssm put-parameter --overwrite`) rồi deploy lại.
- `JWT_SECRET`: đổi xong thì mọi người dùng phải đăng nhập lại.
- `DB_APP_PASSWORD`: service `migrate` tự đặt lại mật khẩu cho `bank_app` khi deploy.
- `DB_PASSWORD`: **không đổi được chỉ bằng SSM.** PostgreSQL chỉ đọc biến này lúc tạo volume lần đầu. Phải chạy `ALTER ROLE bank PASSWORD '...'` trong DB trước, rồi mới sửa SSM.

## Giám sát

SLO, cách tính và error budget: [docs/phase-cloud/slo.md](../docs/phase-cloud/slo.md).

| Thành phần | Việc | RAM tối đa |
|---|---|---|
| Backend `GET /api/metrics` | Độ trễ, lưu lượng, lỗi theo route (`http_request_duration_seconds`), RAM và event loop của Node, tồn đọng outbox. Caddy chặn đường dẫn này từ Internet (`404`), Prometheus đọc trong mạng docker | — |
| `prometheus` | Lấy số mỗi 15 giây, giữ 7 ngày (tối đa 1 GB) | 256 MB |
| `grafana` | Dashboard "Banking: 4 golden signals và SLO" (file `infra/monitoring/grafana/dashboards/banking.json`), datasource tạo sẵn | 192 MB |
| `cadvisor` | RAM, CPU từng container. Trên Docker Desktop (macOS) không đọc được container, panel RAM/CPU container trống; trên Linux (EC2) cần kiểm tra lại khi bật lần đầu | 128 MB |
| `node-exporter` | RAM, swap, CPU, ổ đĩa của máy | 64 MB |

Bốn service này thuộc **profile `monitoring`**, không chạy khi `docker compose up` bình thường:

```bash
docker compose --profile monitoring up -d       # bật
docker compose --profile monitoring stop prometheus grafana cadvisor node-exporter   # tắt
```

Trên server đặt `GRAFANA_ADMIN_PASSWORD` trong `.env` trước khi bật (đăng nhập bằng `admin`). Grafana chỉ nghe ở `127.0.0.1:3001`, không mở cổng nào trên security group. Xem từ máy mình qua SSH tunnel:

```bash
ssh -i ~/Downloads/banking-key.pem -L 3001:localhost:3001 ubuntu@<Elastic IP>
```

rồi mở http://localhost:3001 → Dashboards → Banking. Local: http://localhost:3001, mật khẩu mặc định `admin-dev-only`.

Workflow deploy chạy `docker compose up -d` không có profile, nên không bật hay tắt giám sát. Sửa dashboard: sửa file JSON trong repo (Grafana không cho lưu trên giao diện), rồi `docker compose --profile monitoring restart grafana`.

**Uptime từ Internet (UptimeRobot, miễn phí):** tạo monitor HTTP(s) cho `https://<DOMAIN>/api/health`, mỗi 1 phút, từ khóa `"status":"ok"`, cảnh báo qua email nhóm sau 2 lần lỗi. Số % uptime của UptimeRobot là số đo SLO sẵn sàng 99,5%.

## Backup và khôi phục

Mục tiêu (docs/srs): mất tối đa **1 giờ** dữ liệu, khôi phục trong **30 phút**.

| File | Việc |
|---|---|
| `infra/backup.sh` | `pg_dump -Fc` vào `BACKUP_DIR` (mặc định `~/backups`), kiểm tra file đọc được, đẩy lên S3 nếu có `BACKUP_S3_BUCKET`, xóa bản trên máy cũ hơn `BACKUP_KEEP_HOURS` giờ |
| `infra/restore.sh <file \| s3://... \| latest>` | Hỏi xác nhận, dừng backend và worker, `pg_restore --clean --single-transaction` (lỗi thì giữ nguyên dữ liệu cũ), bật lại, chờ `/api/health`, in số giao dịch và tổng số dư |

### Cài đặt trên server (một lần)

1. **S3:** tạo bucket riêng (ví dụ `insecurebanking-backup-<account id>`, region như EC2), bật *Block all public access*. Thêm Lifecycle rule xóa object sau 7 ngày.
2. **IAM role cho EC2:** IAM → Roles → *Create role* → *AWS service: EC2*, tên `banking-ec2-backup`, inline policy:
   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       { "Effect": "Allow", "Action": ["s3:PutObject", "s3:GetObject"], "Resource": "arn:aws:s3:::<bucket>/*" },
       { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::<bucket>" }
     ]
   }
   ```
   EC2 → chọn máy → *Actions → Security → Modify IAM role* → chọn role này. Máy tự có quyền, không lưu access key trên server.
3. Trên server: `sudo snap install aws-cli --classic`, thêm `BACKUP_S3_BUCKET=<bucket>` vào `.env`, chạy thử `bash infra/backup.sh`.
4. Cron mỗi giờ (`crontab -e`):
   ```
   0 * * * * bash /home/ubuntu/CloudApplicationDevelopment/infra/backup.sh >> /home/ubuntu/backups/backup.log 2>&1
   ```

### Khôi phục

```bash
bash infra/restore.sh latest                                  # bản mới nhất trên máy
bash infra/restore.sh s3://<bucket>/banking-<thời gian>.dump  # bản trên S3, khi máy cũ mất
```

**Dựng máy mới:** làm theo mục "Deploy lên cloud" tới bước `docker compose up -d --build`, sau đó mới restore. Backend khởi động sẽ tạo role `banking_app`; role thuộc cả cluster nên không có trong file backup, thiếu role thì `pg_restore` báo `role "banking_app" does not exist` và không thay đổi gì.

Đã diễn tập ở local (07/12, 23 giao dịch): khôi phục 11 giây từ lúc dừng backend tới khi `/api/health` ok, giao dịch tạo sau lần backup bị mất (đúng RPO), tổng số dư bằng 0. Diễn tập trên EC2 ghi ở [docs/phase-cloud/khoi-phuc.md](../docs/phase-cloud/khoi-phuc.md).

## Database: user owner và user app

- Backend chạy bằng `DB_APP_USER` (mặc định `bank_app`, thuộc role `banking_app`), chỉ được `SELECT/INSERT` trên `ledger_entries`. `DB_USER` là owner, dùng cho migration, seed và tạo `DB_APP_USER`
- Trong Docker, service `migrate` tạo hoặc cập nhật mật khẩu `DB_APP_USER` mỗi lần `docker compose up`. Chạy backend trực tiếp trên máy thì chạy `npm run db:app-user` sau `npm run migration:run`
- Migration tạo bảng mới phải tự `GRANT` cho role `banking_app`, nếu không backend sẽ bị `permission denied`
- Container backend và worker không có credential owner (`DB_USER`, `DB_PASSWORD` bị đặt rỗng trong compose), chỉ service `migrate` có. Seed, dọn dữ liệu cũng chạy qua `migrate`: `docker compose run --rm migrate node dist/database/seed.js`

## Phase 2

Việc của TV5, theo [docs/plan/phan-cong-cong-viec.md](../docs/plan/phan-cong-cong-viec.md):

| Việc | Tuần |
|---|---|
| Dockerfile frontend, service frontend trong compose, job CI frontend | 6 |
| EC2, Caddy HTTPS, cảnh báo ngân sách, tự động deploy khi merge `main` | 6 |
| Service `worker` trong compose (cùng image backend, chạy `node dist/worker.js`) | 8 |
| Tách bước migration khỏi container backend, secret ngoài repo | 9 |
| Backup DB tự động, thử khôi phục và đo thời gian | 9 |
| Terraform cho phần hạ tầng đang dùng, đặt trong thư mục này | 9 |
| Dashboard theo 4 golden signals, SLO | 10 |
| Load test 1×, 5×, 10× bằng k6, kịch bản kill container và khôi phục | 10 |
| Mô hình chi phí, chi phí mỗi giao dịch | 12 |
