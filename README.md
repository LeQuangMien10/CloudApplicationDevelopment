# Digital Banking Simulator

Bài tập lớn môn Phát triển ứng dụng điện toán đám mây, Project 4.
Backend ngân hàng số mô phỏng: tài khoản, chuyển khoản nội bộ, lịch sử giao dịch, audit. Chỉ mô phỏng, không có giao dịch tài chính thật.

## Cấu trúc repo

```
backend/    NestJS + TypeORM + PostgreSQL
frontend/   React + Vite (TV4 Tú)
ai/         Isolation Forest, dịch vụ chấm điểm Python (ai/README.md)
infra/      Docker, CI/CD, cloud (TV5 Hiếu)
docs/       Kế hoạch, database, API, ADR
docker-compose.yml   PostgreSQL và backend cho môi trường dev
.env.example         Biến môi trường mẫu
```

## Chạy nhanh trên máy

Cần: Node.js 22 trở lên, Docker Desktop.

```bash
cp .env.example .env              # chỉnh nếu cần, không commit .env
docker compose up -d db           # PostgreSQL ở cổng 5433
cd backend
npm install
npm run migration:run             # tạo bảng
npm run db:app-user               # tạo DB user cho backend (bank_app)
npm run seed                      # dữ liệu mẫu
npm run start:dev                 # http://localhost:3000/api
npm run start:worker              # worker: outbox, đối soát mỗi ngày, quét giao dịch treo; chạy ở terminal khác (không bắt buộc)
```

Swagger: http://localhost:3000/api/docs

Hoặc chạy cả DB và backend bằng Docker, không cần cài Node (service `migrate` chạy migration trước khi backend khởi động):

```bash
docker compose up -d --build
docker compose run --rm migrate node dist/database/seed.js   # chỉ cần chạy lần đầu
curl http://localhost:3000/api/health
```

Database dev chạy ở cổng **5433** để không trùng với PostgreSQL có thể đã cài sẵn trên máy (cổng 5432). Kết nối bằng DBeaver, pgAdmin: `localhost:5433`, user `bank`, mật khẩu `bank_dev_password`, database `banking`. Muốn đổi cổng thì sửa `DB_PORT` trong `.env`, không cần sửa code.

Backend không dùng user `bank` (owner) khi chạy mà dùng `DB_APP_USER` (mặc định `bank_app`), user này chỉ được `SELECT/INSERT` trên `ledger_entries`. `bank` chỉ dùng cho migration, seed và dọn dữ liệu test.

## Sau khi kéo `main` mới

Khi `main` có thay đổi về thư viện hoặc database, chạy lại trong thư mục `backend`:

```bash
npm install                # thư viện mới
npm run migration:run      # bảng, trigger mới
npm run db:app-user        # tạo hoặc cập nhật user bank_app
npm run start:dev
```

- Chạy bằng Docker thì chỉ cần `docker compose up -d --build`, container tự chạy migration và tạo `bank_app`.
- Lỗi `password authentication failed for user "bank_app"`: chưa chạy `npm run db:app-user`.
- Lỗi `relation ... does not exist`: chưa chạy `npm run migration:run`.
- Muốn làm lại DB từ đầu: `npm run db:reset`. Lệnh này **xóa hết dữ liệu**, rồi tự chạy migration, tạo `bank_app` và seed.

Tài khoản mẫu sau khi seed:

| Vai trò | Email | Mật khẩu | Số tài khoản |
|---|---|---|---|
| admin | admin@bank.local | Admin@123 | |
| operator | operator@bank.local | Staff@123 | |
| auditor | auditor@bank.local | Staff@123 | |
| customer | an@example.com | Password@123 | 100000000001 (10.000.000) |
| customer | binh@example.com | Password@123 | 100000000002 (5.000.000) |
| customer | chi@example.com | Password@123 | 100000000003 (0) |

## Phân công Phase 2

| Thành viên | Vai trò | Thư mục chính |
|---|---|---|
| TV1 Miền | Trưởng nhóm backend, đối soát, ADR, AI | `backend/src/database`, `backend/src/common`, `ai/`, `docs/` |
| TV2 Châu Anh | Xác thực, phân quyền, audit log, khóa tài khoản | `backend/src/auth`, `backend/src/users`, `backend/src/audit` |
| TV3 Nhật | Giao dịch, worker, phát hiện bất thường | `backend/src/transactions`, `backend/src/accounts`, `backend/src/worker`, `backend/src/fraud` |
| TV4 Tú | Frontend | `frontend/` |
| TV5 Hiếu | Cloud và DevOps | `infra/`, `.github/`, Dockerfile |

Lịch tuần, yêu cầu từng tính năng, quy ước làm việc: [docs/plan/phan-cong-cong-viec.md](docs/plan/phan-cong-cong-viec.md)

## Quy ước làm việc

- Không commit thẳng vào `main`. Mỗi việc một nhánh, đặt tên `feat/<việc>`, `fix/<việc>`, ví dụ `feat/auth-login`.
- Merge qua Pull Request, cần ít nhất 1 người review.
- Commit message ngắn gọn theo dạng `feat: ...`, `fix: ...`, `docs: ...`, `test: ...`.
- Đổi schema database thì tạo migration mới, không sửa migration đã merge. Đổi API thì cập nhật DTO và Swagger, báo Miền.
- Không commit `.env`, mật khẩu, khóa bí mật.
