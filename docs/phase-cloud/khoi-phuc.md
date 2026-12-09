# Lỗi và khôi phục

Phụ trách: TV5 Hiếu. Demo bắt buộc "Lỗi và khôi phục". Mục tiêu ([SRS](../srs/README.md)): sẵn sàng 99,5%, mất tối đa **1 giờ** dữ liệu (RPO), khôi phục trong **30 phút** (RTO).

Công cụ:
- `infra/chaos.sh <service>`: gửi `SIGKILL` tới tiến trình chính của container (mô phỏng crash), đo thời gian tới khi container chạy lại và `/api/health` ok, in tổng số dư, giao dịch `processing`, outbox.
  **Không dùng `docker kill` hay `docker stop` để demo:** Docker coi đó là dừng chủ động nên `restart: unless-stopped` không bật lại container (đã thử: worker nằm im ở trạng thái `exited`).
- `infra/backup.sh`, `infra/restore.sh`: backup và khôi phục DB (infra/README.md, mục "Backup và khôi phục").
- Grafana: chụp dashboard trong lúc sự cố (infra/README.md, mục "Giám sát").

## Cách chạy một kịch bản

1. Mở Grafana, đặt khoảng thời gian 15 phút gần nhất.
2. Ở cửa sổ khác chạy tải nền mức 1× để thấy ảnh hưởng tới người dùng (backend/test/load/k6/remote/README.md):
   `k6 run -e BASE=https://<DOMAIN> -e RATE=12 -e DURATION=3m -e LABEL=chaos-<service> backend/test/load/k6/remote/banking.js`
3. Sau khoảng 30 giây: `bash infra/chaos.sh <service>`.
4. Ghi kết quả vào bảng ở cuối file: thời gian khôi phục, số request lỗi (k6), tổng số dư, ảnh dashboard.

## Kịch bản

| # | Kịch bản | Lệnh | Kỳ vọng | Đo và ghi lại |
|---|---|---|---|---|
| 1 | Backend chết giữa lúc chuyển tiền | `bash infra/chaos.sh backend` | Docker tự bật lại container. Giao dịch chưa commit thì PostgreSQL rollback, không mất hay sinh tiền. Request trong lúc chết trả 502 | Giây tới khi health ok; số request lỗi trong k6; tổng số dư = 0; số giao dịch `processing` (job quét xử lý sau 15 phút) |
| 2 | Database chết | `bash infra/chaos.sh db` | `/api/health` trả 503 `DB_UNAVAILABLE` (không treo). DB bật lại, backend tự kết nối lại, không phải restart backend | Giây trả 503; backend có tự hồi phục không; tổng số dư = 0 |
| 3 | Worker chết | `bash infra/chaos.sh worker` | Chuyển tiền không bị ảnh hưởng (việc nền tách khỏi request). Outbox tồn đọng trong lúc worker chết, xử lý hết sau khi bật lại, không mất sự kiện | Lỗi k6 = 0; số `pending` cao nhất (panel Outbox); giây tới khi hết tồn đọng |
| 4 | Dịch vụ chấm điểm chết | `bash infra/chaos.sh scoring` | Worker ghi log bộ ngắt mạch, vẫn gắn cờ bằng luật. Chuyển tiền không bị ảnh hưởng | Log `docker compose logs worker`; cảnh báo luật vẫn được ghi |
| 5 | Reverse proxy chết | `bash infra/chaos.sh caddy` | Trang ngừng truy cập tới khi Caddy bật lại, chứng chỉ giữ nguyên (volume `caddy_data`) | Giây trang ngừng |
| 6 | Mất toàn bộ database | Xem mục dưới | Khôi phục từ backup gần nhất | RTO, RPO thực tế |
| 7 | Gửi lại sau lỗi (client timeout) | Đã có: `backend/test/transfer.e2e-spec.ts` | Cùng `Idempotency-Key` chỉ tạo một giao dịch | Chạy lại e2e, chụp kết quả |

### Kịch bản 6: mất toàn bộ database

**Chỉ chạy khi cả nhóm đồng ý**, sau khi đã có backup mới trên S3. Bấm giờ từ bước 2.

1. `bash infra/backup.sh`. Ghi lại: số giao dịch, tổng số dư (`restore.sh` in các số này sau khi xong, chạy câu SQL tương tự trước khi xóa).
2. Tạo thêm vài giao dịch trên web. Đây là dữ liệu sẽ mất, dùng để đo RPO.
3. Giả lập mất DB: `docker compose stop backend worker db && docker compose rm -f db && docker volume rm cloudapplicationdevelopment_pgdata`. **Không dùng `docker compose down -v`**: lệnh đó xóa cả chứng chỉ của Caddy.
4. `docker compose up -d db backend` (backend tạo lại schema rỗng và role `banking_app`).
5. `RESTORE_YES=1 bash infra/restore.sh s3://<bucket>/<file mới nhất>.dump`.
6. Kiểm tra trên web: đăng nhập, số dư, lịch sử. Giao dịch ở bước 2 không còn (đúng RPO).

## Kết quả

Đã chạy ở local (07/12, máy dev): kịch bản 1 backend chạy lại sau 1,2 giây, `/api/health` ok sau 4,6 giây, tổng số dư 0; kịch bản 3 worker chạy lại và hết tồn đọng outbox sau khoảng 10 giây (gồm thời gian tải image `alpine` lần đầu). Khôi phục từ backup 11 giây; giao dịch tạo sau backup bị mất; tổng số dư bằng 0. Khôi phục khi thiếu role `banking_app` thì báo lỗi và không thay đổi dữ liệu.

Trên EC2 (điền khi chạy):

| # | Ngày | Thời gian khôi phục | Request lỗi (k6) | Tổng số dư sau | Ghi chú, ảnh |
|---|---|---|---|---|---|
| 1 | | | | | |
| 2 | | | | | |
| 3 | | | | | |
| 4 | | | | | |
| 5 | | | | | |
| 6 | | RTO: | RPO: | | |
