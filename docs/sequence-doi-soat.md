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
        Service-->>Cron: mã thoát 0 (ok) hoặc 2 (mismatch)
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
| Hai lần đối soát cùng lúc | Advisory lock, lần sau nhận `409`, script thoát mã 1 | 6 |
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
