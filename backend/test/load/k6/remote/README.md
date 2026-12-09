# Load test trên server thật (k6)

Bản này chạy vào server đã deploy (EC2), khác [`../steady.js`](../steady.js) chỉ chạy ở local:

| | `k6/steady.js` (Miền) | `k6/remote/` (bản này) |
|---|---|---|
| Đích | Backend local, bị chặn nếu không phải localhost | Server thật qua Caddy/HTTPS |
| Tạo dữ liệu | `k6-prepare.ts` ghi thẳng DB, tự ký JWT | `seed-users.js` đăng ký OTP và đăng nhập qua API |
| Tỷ lệ request | 30% chuyển, 40% số dư, 30% lịch sử | 30% chuyển, 35% số dư, 25% lịch sử, 10% tra cứu số TK |
| Dùng cho | Đo ngưỡng của code, số trong [ket-qua-load-test.md](../../../../../docs/phase2/ket-qua-load-test.md) | Đo trên EC2 kèm Grafana, tải nền khi diễn tập chaos ([khoi-phuc.md](../../../../../docs/phase-cloud/khoi-phuc.md)) |

Phụ trách: TV5 Hiếu, TV1 Miền phân tích kết quả. Demo bắt buộc "Load test có latency và tỷ lệ lỗi".

Mục tiêu (docs/srs, [docs/phase-cloud/slo.md](../../../../../docs/phase-cloud/slo.md)): ở **60 request/giây (5×)**, 95% lệnh chuyển tiền dưới **300 ms**, đọc dưới **200 ms**, lỗi dưới **1%**.

| Mức | RATE | Ý nghĩa |
|---|---|---|
| 1× | 12 | Giờ cao điểm ước tính (BRD mục 4) |
| 5× | 60 | Mức SLO phải đạt |
| 10× | 120 | Tìm giới hạn: được phép vượt SLO, cần chỉ ra nghẽn ở đâu |

Tỷ lệ request mỗi mức: 35% `GET /accounts/me`, 25% `GET /transactions`, 10% `GET /accounts/lookup/:số TK`, 30% `POST /transactions/transfer` (1.000 đồng giữa các user test).

## File

| File | Việc |
|---|---|
| `lib.js` | Địa chỉ, user test, đăng nhập, dùng chung |
| `seed-users.js` | Tạo `USERS` user test (đăng ký OTP qua API), operator nạp 100 triệu mỗi người. Chạy một lần, chạy lại thì bỏ qua user đã có |
| `banking.js` | Load test ở `RATE` request/giây trong `DURATION` (mặc định 5 phút), ghi `load-results/remote-<LABEL>-summary.json` (thư mục gốc repo, đã gitignore) |

## Chạy

Không cần cài k6, dùng image docker `grafana/k6` (chạy trong thư mục gốc repo):

```bash
alias k6='docker run --rm -i -v "$PWD":/work -w /work --add-host=host.docker.internal:host-gateway grafana/k6'
```

Trên máy đã cài k6 (`brew install k6`) thì bỏ alias. Tạo thư mục kết quả trước: `mkdir -p load-results`.

### 1. Chuẩn bị server (tạm thời, PHẢI trả lại sau khi test)

Sửa `.env` trên server rồi `docker compose up -d backend`:

```
OTP_SANDBOX=true                    # chỉ trong lúc chạy seed-users.js
RATE_LIMIT_OTP_PER_MIN=1000         # chỉ trong lúc chạy seed-users.js
RATE_LIMIT_LOGIN_PER_MIN=1000       # setup() đăng nhập USERS user từ một IP
RATE_LIMIT_TRANSFER_PER_MIN=1000    # 10× là 36 lệnh chuyển/giây chia cho USERS user
```

Ghi rõ trong báo cáo là rate limit đã được nâng khi test. Test xong xóa các dòng này (về mặc định 5, 30, 5 và `OTP_SANDBOX=false`) rồi `docker compose up -d backend`.

Báo nhóm trước khi chạy trên server thật: trang sẽ chậm, có lúc ngừng ở mức 10×.

### 2. Tạo user test (một lần)

```bash
k6 run -e BASE=https://insecurebanking.duckdns.org -e USERS=100 backend/test/load/k6/remote/seed-users.js
```

### 3. Chạy từng mức, nghỉ 2 phút giữa các mức

Mở Grafana (infra/README.md, mục "Giám sát") trước khi chạy, chụp dashboard lúc mỗi mức đang chạy.

```bash
k6 run -e BASE=https://insecurebanking.duckdns.org -e RATE=12  -e LABEL=1x  backend/test/load/k6/remote/banking.js
k6 run -e BASE=https://insecurebanking.duckdns.org -e RATE=60  -e LABEL=5x  backend/test/load/k6/remote/banking.js
k6 run -e BASE=https://insecurebanking.duckdns.org -e RATE=120 -e LABEL=10x backend/test/load/k6/remote/banking.js
```

Chạy thử ở local trước với `-e BASE=http://host.docker.internal:8080` (alias docker) hoặc `-e BASE=http://localhost:8080` (k6 cài trên máy), `-e DURATION=30s`. Ở local đi thẳng vào nginx vì Caddy chỉ nhận tên miền `localhost`.

Đã chạy thử ở local (07/12): seed 10 user (40/40 check đạt), 5 rps trong 20 giây: chuyển tiền p95 31 ms, đọc p95 17 ms, lỗi 0%, tổng số dư sau test bằng 0.

### 4. Kiểm tra sau mỗi mức

```bash
docker compose exec db psql -U bank -d banking -c "SELECT sum(balance) FROM accounts"   # phải bằng 0
docker compose exec db psql -U bank -d banking -c "SELECT status, count(*) FROM outbox_events GROUP BY 1"  # pending về 0 sau vài phút
```

## Đọc kết quả

- **Số k6 có cả thời gian mạng** từ máy chạy k6 tới server (Việt Nam tới Sydney khoảng 100–150 ms). So với SLO thì dùng **p95 phía server** trên Grafana (panel "SLO"). Báo cáo ghi cả hai: phía server để so SLO, phía k6 là độ trễ người dùng thấy.
- Muốn số k6 sạch hơn: tạo tạm một EC2 `t3.micro` cùng region, cài k6, chạy từ đó, xong thì terminate (vài cent).
- `dropped_iterations` lớn hơn 0: k6 thiếu VU, server trả chậm tới mức không giữ được tốc độ. Đây là dấu hiệu quá tải.
- Lỗi `429`: rate limit chưa nâng đủ, không phải lỗi hệ thống. Chạy lại sau khi nâng.
- Tìm nghẽn ở 10× trên Grafana: CPU container nào chạm 1 core, RAM/swap của máy, event loop lag của backend, p95 route nào tăng trước.

## Báo cáo (docs/phase-cloud/bao-cao-tai.md, Miền phân tích)

Bảng cho mỗi mức: RATE mục tiêu và thực tế, số request, p50/p95/p99 chuyển tiền và đọc (k6 và phía server), tỷ lệ lỗi, CPU và RAM cao nhất, tổng số dư sau test, kết luận đạt hay không đạt SLO. Kèm ảnh dashboard và nhận xét điểm nghẽn ở 10×.
