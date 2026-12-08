# Ma trận phân quyền: endpoint × vai trò

Rà soát toàn bộ endpoint của hệ thống theo ma trận phân quyền, đối chiếu [threat-model.md](threat-model.md) (rủi ro 3 — vượt quyền) và bộ e2e. Mỗi ô ghi hành vi **thật** của code kèm bằng chứng test. Đơn vị vai trò: `Khách` = chưa đăng nhập, `Cus` = customer, `Op` = operator, `Aud` = auditor, `Adm` = admin.

Cách đọc: `✓ 200/201` = được gọi thành công; `403` = guard chặn; `401` = chưa đăng nhập; `—` = endpoint công khai không cần token. ⚠️ đánh dấu chỗ hành vi code **lệch tài liệu** — xem mục "Lệch đã phát hiện" cuối trang.

## Xác thực (công khai)

| Endpoint                 | Khách | Cus   | Op    | Aud   | Adm   | Bằng chứng                                                                 |
| ------------------------ | ----- | ----- | ----- | ----- | ----- | -------------------------------------------------------------------------- |
| `POST /auth/register`    | ✓ 201 | ✓ 201 | ✓ 201 | ✓ 201 | ✓ 201 | `register-phone.e2e` (mọi vai trò đều đăng ký được customer)               |
| `POST /auth/otp/request` | ✓ 200 | ✓ 200 | ✓ 200 | ✓ 200 | ✓ 200 | `otp-request.e2e` (throttle + cooldown áp cho mọi vai trò)                 |
| `POST /auth/login`       | ✓ 200 | ✓ 200 | ✓ 200 | ✓ 200 | ✓ 200 | `login-identifier.e2e`, `login-lockout.e2e` (khóa/throttle áp mọi vai trò) |
| `GET /health`            | ✓ 200 | ✓ 200 | ✓ 200 | ✓ 200 | ✓ 200 | `app.e2e`                                                                  |

## Đã đăng nhập (JwtAuthGuard, không @Roles)

| Endpoint                              | Khách | Cus                    | Op                                                              | Aud         | Adm                                                                                                                                             | Bằng chứng                                                                                                                                                                                                  |
| ------------------------------------- | ----- | ---------------------- | --------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /auth/me`                        | 401   | ✓ 200                  | ✓ 200                                                           | ✓ 200       | ✓ 200                                                                                                                                           | `roles.e2e` (me trả role), `login-identifier.e2e` (staff `phone: null`)                                                                                                                                     |
| `GET /accounts/me`                    | 401   | ✓ 200 (tài khoản mình) | ⚠️ `200 []`                                                     | ⚠️ `200 []` | ✓ `200` (1 dòng: **tài khoản quỹ** `000000000000`, seed gán cho admin)                                                                          | `role-matrix.e2e`                                                                                                                                                                                           |
| `GET /accounts/lookup/:accountNumber` | 401   | ✓ 200                  | ✓ 200                                                           | ✓ 200       | ✓ 200                                                                                                                                           | `operator-account-lookup.e2e` (mọi vai trò đăng nhập đều nhận 3 trường: số TK, tên, trạng thái — không số dư;endpoint cho màn hình chuyển khoản). Số dư theo vai trò xem hàng `/operator/accounts` bên dưới |
| `POST /transactions/transfer`         | 401   | ✓ 201                  | `404 SENDER_ACCOUNT_NOT_FOUND` (staff không có tài khoản nguồn) | như Op      | `404 SENDER_ACCOUNT_NOT_FOUND`: admin **sở hữu tài khoản quỹ** nhưng chuyển khoản chặn tài khoản `isSystem`, kể cả khi quỹ dương (issue #38)    | `transfer.e2e` (customer; 6b chuyển vào quỹ `404`), `role-matrix.e2e` (operator `404 SENDER_ACCOUNT_NOT_FOUND`; admin từ quỹ dương `404`)                                                                   |
| `GET /transactions`                   | 401   | ✓ 200 (của mình)       | ⚠️ `404 ACCOUNT_NOT_FOUND`                                      | ⚠️ `404`    | ✓ `200` (history của **tài khoản quỹ** — gồm các giao dịch nạp)                                                                                 | `transfer.e2e` (customer); **lệch api.md** — xem cuối trang; cột Adm: `role-matrix.e2e`                                                                                                                     |
| `GET /transactions/:id`               | 401   | ✓ 200 (bên gửi/nhận)   | ⚠️ `404 TRANSACTION_NOT_FOUND`                                  | ⚠️ `404`    | chia trường hợp: giao dịch có **quỹ tham gia** (nạp tiền — quỹ là bên gửi) thì `200`; giao dịch **khách-khách** thì `404 TRANSACTION_NOT_FOUND` | `transfer.e2e` (4.3 customer), `role-matrix.e2e` (cột Adm cả 2 trường hợp); **lệch api.md**                                                                                                                 |

## Hộp thông báo (F13: JwtAuthGuard, không @Roles)

Mỗi user chỉ thấy thông báo của mình. Staff không có tài khoản nhận tiền (admin sở hữu quỹ nhưng quỹ chỉ là bên gửi), nên không có thông báo nào.

| Endpoint                              | Khách | Cus                                                     | Op                         | Aud     | Adm     | Bằng chứng                                                                                                                                               |
| ------------------------------------- | ----- | ------------------------------------------------------- | -------------------------- | ------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /notifications`                  | 401   | ✓ 200 (của mình)                                        | ✓ `200` rỗng               | như Op  | như Op  | `notifications-api.e2e` (1, 2, 5), `role-matrix.e2e` (hộp thông báo F13)                                                                                 |
| `PATCH /notifications/:id/read`       | 401   | ✓ 200 (của mình); của người khác `404`, không bị đánh dấu | `404 NOTIFICATION_NOT_FOUND` | như Op  | như Op  | `notifications-api.e2e` (6, 8), `role-matrix.e2e`                                                                                                        |
| `POST /notifications/read-all`        | 401   | ✓ 200 (chỉ của mình)                                    | ✓ `200 { updated: 0 }`     | như Op  | như Op  | `notifications-api.e2e` (9), `role-matrix.e2e`                                                                                                           |
| `GET /notifications/stream` (SSE)     | 401   | ✓ 200, chỉ sự kiện của mình; quá 5 stream `429`         | ✓ 200 (cùng guard)         | như Op  | như Op  | `notifications-stream.e2e` (1–6). Cột staff: cùng `JwtAuthGuard` với `GET /notifications`, chưa có test stream riêng cho staff                            |

## Admin

| Endpoint                        | Khách | Cus | Op  | Aud | Adm   | Bằng chứng                           |
| ------------------------------- | ----- | --- | --- | --- | ----- | ------------------------------------ |
| `GET /admin/users`              | 401   | 403 | 403 | 403 | ✓ 200 | `roles.e2e` (5b.2, 5d.4), `app.e2e`  |
| `PATCH /admin/users/:id/status` | 401   | 403 | 403 | 403 | ✓ 200 | `app.e2e` (khóa rồi mở), `audit.e2e` |

## Operator

| Endpoint                                | Khách | Cus | Op    | Aud                 | Adm   | Bằng chứng                                |
| --------------------------------------- | ----- | --- | ----- | ------------------- | ----- | ----------------------------------------- |
| `GET /operator/accounts?accountNumber=` | 401   | 403 | ✓ 200 | ✓ 200 (không số dư) | ✓ 200 | `operator-account-lookup.e2e` (5d.1–5d.4) |
| `PATCH /operator/accounts/:id/status`   | 401   | 403 | ✓ 200 | 403                 | ✓ 200 | `operator-accounts.e2e` (5c.7)            |
| `POST /operator/accounts/:id/deposit`   | 401   | 403 | ✓ 201 | 403                 | ✓ 201 | `operator-deposit.e2e`                    |
| `GET /operator/fraud-flags`             | 401   | 403 | ✓ 200 | ✓ 200               | ✓ 200 | `fraud-flags-api.e2e` test 1              |
| `PATCH /operator/fraud-flags/:id`       | 401   | 403 | ✓ 200 | 403                 | ✓ 200 | `fraud-flags-api.e2e` test 7              |

## Auditor, Admin

| Endpoint                          | Khách | Cus | Op  | Aud   | Adm   | Bằng chứng                                                                      |
| --------------------------------- | ----- | --- | --- | ----- | ----- | ------------------------------------------------------------------------------- |
| `GET /audit-logs`                 | 401   | 403 | 403 | ✓ 200 | ✓ 200 | `audit.e2e` (5b.6 customer 403)                                                 |
| `GET /reconciliation/reports`     | 401   | 403 | 403 | ✓ 200 | ✓ 200 | `reconciliation.e2e` (customer + operator 403)                                  |
| `GET /reconciliation/reports/:id` | 401   | 403 | 403 | ✓ 200 | ✓ 200 | `reconciliation.e2e`                                                            |
| `POST /reconciliation/run`        | 401   | 403 | 403 | 403   | ✓ 201 | `reconciliation.e2e` (auditor 403), `role-matrix.e2e` (customer + operator 403) |

## Lệch đã phát hiện khi rà ma trận

1. **⚠️ ĐÃ XỬ LÝ (PR #35): api.md ghi "Operator, Auditor xem được giao dịch của mọi tài khoản" — code KHÔNG làm điều này.** `TransactionsService.getTransactionHistory/getTransactionById` tra cứu account theo `userId` chặt: staff không sở hữu tài khoản nào nên nhận `404 ACCOUNT_NOT_FOUND` / `404 TRANSACTION_NOT_FOUND`. Đây là hành vi từ Phase 1 (trước khi có vai trò), api.md viết như tính năng đã có.
   **Hướng xử lý đã chọn: sửa api.md khớp code** — vì (1) tính năng staff view chưa từng tồn tại, implement bây giờ là thêm tính năng mới (cần spec riêng, đụng service của TV3) đúng lúc đóng băng tính năng tuần 13; (2) nhu cầu nghiệp vụ điều tra của staff đã được che bằng `audit-logs`, `operator/fraud-flags`, `reconciliation`; (3) nguyên tắc đề: "Build less, but design well". api.md đã sửa thành khẳng định hành vi thật + ghi hướng tương lai. Ma trận này ghi theo hành vi code thật; nếu nhóm sau này implement staff view thì đổi cả code, docs và test theo.
2. **ĐÃ XỬ LÝ (issue #38): chuyển khoản không chặn tài khoản quỹ `000000000000`.** Tra cứu và khóa/mở đã coi quỹ là tài khoản ẩn, nhưng `POST /transactions/transfer` không kiểm `isSystem`: khách chuyển được tiền vào quỹ, admin (chủ quỹ theo seed) rút được tiền ra khi quỹ dương, đi ngoài luồng nạp tiền của operator. Không do #35 gây ra, chỉ phát hiện khi rà ma trận.
   **Hướng xử lý:** `TransactionsService.transfer` lọc `isSystem = false` ngay trong các câu truy vấn tài khoản, nên quỹ được coi như không tồn tại: trả `404` giống tài khoản không tồn tại, không lưu giao dịch `failed`, và dòng quỹ không bị khóa (lệnh nạp tiền không phải chờ).

## Cách duy trì

Thêm endpoint mới → thêm hàng vào đúng nhóm phân quyền, chạy `npm run test:e2e` rồi điền bằng chứng; pair mới chưa có test thì thêm assert vào `role-matrix.e2e-spec.ts` hoặc spec nghiệp vụ của endpoint đó trước khi merge.
