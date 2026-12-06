# Sequence diagram: Đối soát (F7) và quét giao dịch treo

> Phụ trách: TV1 Miền. Admin chạy tay qua `POST /api/reconciliation/run`, hoặc worker chạy định kỳ mỗi ngày. Cả hai gọi chung `ReconciliationService.run()`. Quét giao dịch treo ở [mục cuối](#quét-giao-dịch-treo).

```mermaid
sequenceDiagram
    autonumber
    actor Admin
    participant Worker as Worker (F5)
    participant API as ReconciliationController
    participant Guard as JwtAuthGuard, RolesGuard
    participant Service as ReconciliationService
    participant DB as PostgreSQL

    alt Admin chạy tay
        Admin->>API: POST /reconciliation/run
        API->>Guard: JWT hợp lệ, role admin?
        Guard-->>API: Sai thì 401 / 403
        API->>Service: run(manual, admin)
    else Chạy định kỳ mỗi ngày
        Worker->>Service: run(scheduled), mỗi ngày lúc RECONCILIATION_DAILY_AT_UTC
    end

    Service->>DB: BEGIN ISOLATION LEVEL REPEATABLE READ
    Service->>DB: pg_try_advisory_xact_lock
    alt Đang có lần đối soát khác
        DB-->>Service: false
        Service->>DB: ROLLBACK
        Service-->>API: 409 RECONCILIATION_IN_PROGRESS
    else Lấy được khóa
        Note over Service,DB: Mỗi kiểm tra là một câu SQL, đọc trên snapshot của transaction
        Service->>DB: (2) count, sum(balance) của accounts
        Service->>DB: (1) balance so với tổng credit - debit<br/>và balance_after dòng sổ cái mới nhất
        Service->>DB: (3) số dòng sổ cái của từng giao dịch,<br/>giao dịch processing quá 15 phút
        Service->>Service: status = ok nếu cả 3 đạt, cắt details còn 100 mục
        Service->>DB: INSERT reconciliation_reports
        opt Chạy tay
            Service->>DB: INSERT audit_logs (reconciliation_run)
        end
        Service->>DB: COMMIT
        alt status = mismatch
            Service->>Service: Log warn
        end
        Service-->>API: 201 báo cáo
        Service-->>Worker: báo cáo (chạy định kỳ)
    end
```

## Đối soát phát hiện được gì

Đối soát là lớp kiểm tra độc lập. Nó đứng sau các lớp chặn đã có: transaction của chuyển tiền, ràng buộc và trigger trong DB.

| Tình huống | Vì sao có thể xảy ra | Kiểm tra phát hiện | Test e2e |
|---|---|---|---|
| Số dư bị sửa thẳng trong DB, tổng toàn hệ thống lệch | Sửa tay, lỗi code cập nhật số dư mà không ghi sổ cái | (1) tài khoản lệch, (2) tổng khác 0 | 3 |
| Hai tài khoản lệch bù trừ nhau, tổng vẫn bằng 0 | Sửa tay cả hai bên | (1) từng tài khoản | 2 |
| Giao dịch `completed` thiếu hoặc lệch sổ cái | Trigger lúc commit chỉ áp dụng cho chuyển khoản, không áp dụng cho nạp tiền (`deposit`) | (3) `ledger_missing_or_unbalanced` | 4 |
| Giao dịch `failed`, `processing` lại có dòng sổ cái | DB không chặn trường hợp này | (3) `ledger_on_not_completed` | |
| Giao dịch treo ở `processing` | Service chết giữa chừng ở các luồng sau này có lưu trạng thái trung gian. Chuyển khoản hiện tại chạy trong một transaction nên chết giữa chừng là rollback, không để lại `processing` | (3) `stuck_processing` sau 15 phút. Job quét giao dịch treo xử lý, xem mục cuối | 5 |
| `balance_after` của dòng sổ cái mới nhất sai | Sửa sổ cái ở chế độ bảo trì | (1) so với `lastBalanceAfter` | |

## Khi chính việc đối soát gặp sự cố

| Tình huống | Xử lý | Test e2e |
|---|---|---|
| Đối soát chạy đúng lúc đang có chuyển tiền | Mỗi kiểm tra là một câu SQL nên không báo lệch giả. Không khóa bảng, chuyển tiền không bị chặn | 8 |
| Hai lần đối soát cùng lúc | Advisory lock, lần sau nhận `409`. Worker bỏ qua lần đó, script chạy tay thoát mã 1 | 6 |
| DB lỗi giữa chừng | Transaction rollback, không có báo cáo dở dang. Worker ghi log lỗi, lần chạy sau vẫn theo lịch | |
| Lộ credential của app | `banking_app` chỉ `SELECT`, `INSERT`, không sửa, xóa được báo cáo cũ | 7 |
| Quá nhiều mục lệch | `details` giữ 100 mục mỗi loại và bật `truncated`, các cột đếm vẫn đúng | Unit test |

## Quét giao dịch treo

Ứng với tình huống lỗi "Service crashes during transaction" của đề. Chuyển khoản hiện tại chạy trong một DB transaction nên service chết giữa chừng thì PostgreSQL rollback, không để lại gì. Job này là lớp phòng thủ cho dữ liệu bị ghi dở vì lý do khác và cho các luồng sau này có trạng thái trung gian.

```mermaid
sequenceDiagram
    autonumber
    participant Worker as Worker (F5)
    participant Service as StuckTransactionsService
    participant DB as PostgreSQL

    Worker->>Service: resolve(), mỗi 5 phút
    Service->>DB: BEGIN
    Service->>DB: SELECT transactions processing quá 15 phút<br/>LIMIT 100 FOR UPDATE SKIP LOCKED
    Note over Service,DB: Đang bị tiến trình khác giữ khóa thì bỏ qua, lần sau xử lý
    Service->>DB: Giao dịch nào đã có dòng sổ cái?
    alt Chưa có sổ cái: chắc chắn chưa có tiền đi
        Service->>DB: UPDATE status = failed, failure_reason = PROCESSING_TIMEOUT
        Service->>DB: UPDATE idempotency_keys: response 422 PROCESSING_TIMEOUT
        Service->>DB: INSERT audit_logs (transaction_timed_out, actor system)
    else Đã có sổ cái: không đoán completed hay failed
        Service->>Service: Giữ nguyên, log warn để kiểm tra tay
    end
    Service->>DB: COMMIT
    Service-->>Worker: giao dịch đã hủy, giao dịch cần kiểm tra tay
```

| Tình huống | Xử lý | Test e2e |
|---|---|---|
| Treo quá 15 phút, chưa có sổ cái | Chuyển `failed`. Client gửi lại cùng Idempotency-Key nhận `422 PROCESSING_TIMEOUT`, tạo lệnh mới bằng key mới | 1 |
| Mới `processing` dưới 15 phút | Chưa coi là treo, có thể vẫn đang xử lý | 2 |
| Treo nhưng đã có sổ cái | Không tự sửa, vì đoán sai là sai tiền. Log cảnh báo, đối soát báo `ledger_on_not_completed` | 3 |
| Giao dịch đang bị tiến trình khác giữ khóa | `SKIP LOCKED` bỏ qua, lần chạy sau mới xử lý. Hai lần chạy job cùng lúc cũng không xử lý trùng | 4 |
| Job lỗi giữa chừng | Cả lô rollback, lần sau chạy lại từ đầu | |

## Lịch chạy

Worker (`node dist/worker.js`) chạy hai job này cùng với xử lý outbox, code ở `backend/src/worker/scheduled-jobs.runner.ts`.

| Job | Lịch | Khi worker khởi động |
|---|---|---|
| Đối soát | Mỗi ngày lúc `RECONCILIATION_DAILY_AT_UTC`, mặc định 19:00 UTC (02:00 giờ Việt Nam) | Lần đối soát định kỳ gần nhất đã quá 24 giờ, hoặc chưa có lần nào, thì chạy bù ngay. Worker tắt đúng lúc đến giờ chạy cũng không mất một ngày đối soát |
| Quét giao dịch treo | Mỗi `STUCK_SCAN_INTERVAL_MS`, mặc định 5 phút | Chạy ngay một lần |

- Mỗi job chạy xong mới hẹn lần sau, nên một job không chạy chồng lên chính nó. Job lỗi chỉ ghi log, lần sau vẫn chạy theo lịch.
- Nhiều worker chạy cùng lúc vẫn an toàn: đối soát có khóa advisory, worker không lấy được khóa thì bỏ qua lần đó. Quét giao dịch treo dùng `SKIP LOCKED`.
- Tắt worker (`SIGTERM`) thì chờ job đang chạy xong rồi mới đóng kết nối DB.
- `SCHEDULED_JOBS_ENABLED=false` thì worker chỉ xử lý outbox.
- Script `run-reconciliation.js` và `resolve-stuck-transactions.js` vẫn giữ để chạy tay một lần, ví dụ khi demo hoặc kiểm tra sau sự cố. Mã thoát 0 khi khớp hoặc xong, 2 khi lệch hoặc còn giao dịch cần kiểm tra tay, 1 khi lỗi.
- Phát hiện lệch hiện ghi log `warn`. Gửi email cảnh báo qua outbox làm sau, cùng phần email của worker.

## Kịch bản demo

Khoảng 5 phút. Cho thấy đối soát bắt được lệch mà tổng số dư không bắt được, giao dịch treo được xử lý, và báo cáo là bằng chứng không sửa được.

**Chuẩn bị**
- `docker compose up -d --build`. Swagger mở ở `http://localhost:8080/api/docs`; trên server là `https://<DOMAIN>/api/docs`.
- Đăng nhập trong Swagger hai tab: admin (`admin@bank.local` / `Admin@123`) và auditor (`auditor@bank.local` / `Staff@123`). DB tạo trước khi có tài khoản staff thì seed bỏ qua, phải `db:reset` hoặc thêm tay.
- Một cửa sổ psql bằng owner: `docker compose exec db psql -U bank -d banking`.

| # | Hành động | Điều người xem thấy |
|---|---|---|
| 1 | Admin `POST /api/reconciliation/run` | `201`, `status: "ok"`, `totalBalance: "0.00"`, `mismatchedAccounts: 0` |
| 2 | psql: `SELECT account_number, balance FROM accounts WHERE account_number IN ('000000000000', '100000000001', '100000000002');` | Tài khoản quỹ `000000000000` âm đúng bằng tổng tiền đã phát cho khách, nên tổng mọi tài khoản bằng 0 |
| 3 | psql: `UPDATE accounts SET balance = balance + 1 WHERE account_number = '100000000001'; UPDATE accounts SET balance = balance - 1 WHERE account_number = '100000000002';` rồi admin chạy đối soát | `mismatch`, `mismatchedAccounts: 2` nhưng `totalBalance` vẫn `"0.00"`. `details.accountMismatches` ghi `balance` và `ledgerBalance` của từng tài khoản. Chỉ kiểm tổng thì không thấy lệch này |
| 4 | psql: `UPDATE accounts SET balance = balance + 1 WHERE account_number = '100000000002';` rồi chạy đối soát | Còn 1 tài khoản lệch, `totalBalance: "1.00"`: tiền tự sinh ra trong hệ thống |
| 5 | psql: `UPDATE accounts SET balance = balance - 1 WHERE account_number = '100000000001';` rồi chạy đối soát | Trở lại `ok`. Mỗi lần chạy là một báo cáo mới, báo cáo lệch trước đó vẫn còn |
| 6 | psql: tạo giao dịch treo (câu lệnh bên dưới) rồi chạy đối soát | `invalidTransactions: 1`, `problem: "stuck_processing"` |
| 7 | `docker compose exec backend node dist/reconciliation/resolve-stuck-transactions.js`, rồi psql: `SELECT status, failure_reason FROM transactions WHERE description = 'Demo giao dịch treo';`, rồi chạy đối soát | Log "hủy 1, cần kiểm tra tay 0". Giao dịch thành `failed`, `PROCESSING_TIMEOUT`. Đối soát trở lại `ok`. Có worker chạy thì không cần lệnh này: worker quét mỗi 5 phút, muốn nhanh khi demo thì đặt `STUCK_SCAN_INTERVAL_MS=10000` |
| 8 | Auditor `GET /api/reconciliation/reports`, rồi auditor `POST /api/reconciliation/run` | Auditor xem được các báo cáo vừa tạo, mới nhất trước. Chạy đối soát thì `403 FORBIDDEN` |
| 9 | psql: `SELECT action, actor_role, metadata->>'status' FROM audit_logs WHERE action IN ('reconciliation_run', 'transaction_timed_out') ORDER BY created_at DESC LIMIT 5;` | Mỗi lần admin chạy có `reconciliation_run` kèm kết quả. Giao dịch bị hủy có `transaction_timed_out` với actor `system` |
| 10 | `docker compose exec db psql -U bank_app -d banking -c "DELETE FROM reconciliation_reports"` | `permission denied`: lộ credential của app cũng không xóa được báo cáo lệch |

Câu lệnh tạo giao dịch treo ở bước 6, giả lập service chết khi giao dịch đang `processing` từ 20 phút trước:

```sql
INSERT INTO transactions (type, status, from_account_id, to_account_id, amount, description, initiated_by, created_at)
SELECT 'transfer', 'processing', a.id, b.id, 50000, 'Demo giao dịch treo', a.user_id, now() - interval '20 minutes'
FROM accounts a, accounts b
WHERE a.account_number = '100000000001' AND b.account_number = '100000000002';
```

**Ý cần nói**
- Bước 3 và 4 là lý do có kiểm tra (1) cho từng tài khoản bên cạnh kiểm tra (2) tổng bằng 0.
- Đối soát không khóa bảng và không báo lệch giả khi đang có chuyển tiền. Phần này không demo trực tiếp, bằng chứng là test e2e số 8.
- Bước 7: job chỉ tự hủy khi chắc chắn chưa có tiền đi, tức chưa có dòng sổ cái. Đã có sổ cái thì để người kiểm tra (test e2e số 3 của `stuck-transactions`).

**Sau demo:** số dư đã trả lại ở bước 5. Giao dịch demo ở trạng thái `failed` và không có sổ cái nên đối soát lần sau vẫn `ok`; muốn dọn hẳn thì `npm run db:reset`.
