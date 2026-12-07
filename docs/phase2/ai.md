# Phase 2: phát hiện bất thường bằng luật kết hợp Isolation Forest (spec chi tiết)

Phụ trách: TV1 Miền, TV3 Nhật. Tuần 11. Spec tổng quát ở [spec.md](spec.md), mục AI và F6. Kiến trúc: [kien-truc.md](../overview/kien-truc.md).

## 1. Mục tiêu và phạm vi

**Mục tiêu:** UC7, phát hiện giao dịch đáng ngờ để Operator xem xét.
- Chỉ **gắn cờ**, không chặn hay hoàn tác giao dịch. Operator là người quyết định cuối cùng (`confirmed`, `dismissed`).
- So sánh hai cấu hình bằng precision và recall trên dữ liệu giả lập có nhãn: chỉ dùng luật cố định (F6), và luật kết hợp Isolation Forest.
- Ghi lý do không dùng LLM vào ADR 008.

**Ngoài phạm vi:**
- Dữ liệu thật, huấn luyện trên dữ liệu người dùng thật.
- Chặn giao dịch theo thời gian thực.
- LLM, model học có giám sát, huấn luyện lại tự động.

## 2. Luồng xử lý

```mermaid
sequenceDiagram
    autonumber
    participant DB as PostgreSQL
    participant W as Worker (handler F6)
    participant S as Dịch vụ chấm điểm

    DB->>W: Sự kiện TRANSFER_COMPLETED (transactionId, 2 tài khoản, amount)
    W->>DB: Tính đặc trưng bằng SQL, chỉ dùng dữ liệu trước giao dịch
    W->>W: Chấm 4 luật cố định
    alt SCORING_URL để trống, hoặc bộ ngắt mạch đang mở
        W->>W: Bỏ qua model, chỉ dùng luật
    else Gọi dịch vụ
        W->>S: POST /score (đặc trưng), timeout 300 ms
        alt Dịch vụ trả kết quả đúng định dạng
            S-->>W: score, isAnomaly, modelVersion
        else Lỗi, quá thời gian hoặc sai định dạng
            W->>W: Bỏ qua model, chỉ dùng luật, ghi log, đếm lỗi cho bộ ngắt mạch
        end
    end
    W->>DB: Ghi fraud_flags cho mỗi luật trúng và ML_ANOMALY nếu có, cùng transaction đánh dấu sự kiện done
```

- Handler chạy trong transaction của worker (F5). Ghi `fraud_flags` bằng `INSERT ... ON CONFLICT DO NOTHING` theo unique `(transaction_id, rule_code)`, nên xử lý lại không tạo cảnh báo trùng.
- **Dịch vụ chấm điểm lỗi thì handler không ném lỗi.** Ném lỗi sẽ làm worker thử lại cả sự kiện, trong khi luật vẫn chạy được. Handler ghi log `scoring_unavailable` và chỉ dùng kết quả của luật.
- **Hệ quả:** sự kiện vẫn thành `done` và **không bao giờ được model chấm lại**. Giao dịch xảy ra trong lúc dịch vụ lỗi chỉ có kết quả của luật. Chấm bù, nếu cần, là một script riêng làm sau.
- **Bộ ngắt mạch:** handler chạy trong transaction của worker, mỗi lần gọi bị treo giữ khóa dòng outbox và một kết nối DB thêm tới 300 ms. Tồn 1.000 sự kiện thì riêng thời gian chờ đã khoảng 5 phút. Vì vậy lỗi liên tiếp 5 lần thì ngừng gọi dịch vụ trong 30 giây; trong thời gian đó chỉ dùng luật và chỉ ghi log một lần. Trạng thái giữ trong bộ nhớ của worker.
- **`SCORING_URL` để trống thì không gọi dịch vụ.** F6 merge trước khi có dịch vụ, CI và máy dev cũng không có service `scoring`. Worker cảnh báo một lần lúc khởi động (giống cảnh báo "chưa có handler" của F5), không ghi log lỗi cho từng sự kiện. PR F6 dựng sẵn chỗ cắm dịch vụ chấm điểm, ban đầu chỉ có nhánh "không gọi"; bước 5 ở mục 12 chỉ viết thêm phần gọi HTTP.

## 3. Dữ liệu giả lập

### 3.1. Cách sinh

Script Python `ai/data/generate.py`, seed cố định để chạy lại ra đúng dữ liệu. Output dạng CSV trong `ai/data/out/` (không commit, sinh lại khi cần):

| File | Cột |
|---|---|
| `accounts.csv` | `account_id`, `account_number`, `profile` (`salaried`, `student`, `merchant`, `employer`, `mule`), `opened_at`, `opening_balance` |
| `transactions.csv` | `transaction_id`, `from_account_id`, `to_account_id`, `amount`, `created_at`, `status` (`completed`, `failed`), `failure_reason`, `balance_after_from`, `balance_after_to`, `label` (0 bình thường, 1 bất thường), `anomaly_type`, `anomaly_group_id` (hai cột cuối rỗng nếu bình thường) |

- Quy mô mặc định: 1.000 tài khoản, 60 ngày, khoảng 50.000 giao dịch. Chỉnh bằng tham số dòng lệnh.
- Số tiền là VND, làm tròn tới đơn vị đồng, ghi dạng chuỗi như API (`"1500000.00"`).
- `created_at` theo ISO 8601 UTC, có đuôi `Z`. Python và SQL cùng đổi sang `Asia/Ho_Chi_Minh` trước khi lấy giờ.
- Số dư được tính tuần tự theo thời gian, không cho số dư âm. Như vậy `balance_after_from` và đặc trưng về số dư là thật, không phải số ngẫu nhiên.
- **Có giao dịch `failed`:** lệnh chuyển nào làm số dư âm thì ghi thành `failed`, `failure_reason = INSUFFICIENT_FUNDS`, không bỏ đi. Giao dịch `failed` không có `balance_after_*` và không có sổ cái, giống bảng `transactions` thật. `VELOCITY_BURST` có thể chứa vài lần thất bại. Thiếu `failed` thì `tx_count_*` tính bằng Python và bằng SQL sẽ lệch nhau.
- **`balance_after_to`** cần để nạp vào PostgreSQL: giao dịch `completed` phải có đủ 2 dòng sổ cái debit và credit, không thì trigger `EnforceTransferLedgerIntegrity` từ chối commit.
- **Bộ dữ liệu nhỏ cho kiểm tra khớp** (mục 4) được commit ở `ai/tests/fixtures/`, để thấy được khi fixture thay đổi.
- **Script nạp CSV vào DB** (Nhật): tạo `accounts`, `transactions`, `ledger_entries` đúng ràng buộc, chạy bằng owner và bật chế độ bảo trì sổ cái như `withLedgerMaintenance` của test e2e. Dùng cho kiểm tra khớp và cho e2e của F6.

### 3.2. Hành vi bình thường

| Hồ sơ | Hành vi |
|---|---|
| `salaried` | Nhận lương mỗi tháng từ một tài khoản `employer`. Trả hóa đơn cố định đầu tháng. Chuyển tiền nhỏ cho 3 đến 8 người quen, lặp lại. Mua hàng ở các tài khoản `merchant` |
| `student` | Nhận tiền từ 1 đến 2 người thân. Chi tiêu nhỏ, nhiều lần |
| `merchant` | Nhận nhiều khoản nhỏ từ nhiều người. Thỉnh thoảng chuyển một khoản lớn sang tài khoản quen |
| `employer` | Chi lương hàng loạt vào một ngày cố định mỗi tháng |

Giờ giao dịch theo phân bố ngày đêm: tập trung từ 8 giờ đến 22 giờ, rất ít từ 0 giờ đến 5 giờ.

Dữ liệu bình thường **cố ý có trường hợp trúng luật**, ví dụ `employer` chi lương hàng loạt trúng `HIGH_VELOCITY`, `merchant` chuyển khoản lớn trúng `LARGE_AMOUNT`. Có như vậy mới đo được cảnh báo sai, và người đọc kết quả không nghĩ luật bị lỗi.

### 3.3. Mẫu bất thường có nhãn

Tỷ lệ bất thường mặc định khoảng 2% số giao dịch. Mỗi giao dịch bất thường có `label = 1` và đúng một `anomaly_type`:

| `anomaly_type` | Mô tả | Luật F6 nào có thể bắt |
|---|---|---|
| `LARGE_SPIKE` | Số tiền gấp 10 đến 50 lần trung bình 30 ngày của tài khoản | `LARGE_AMOUNT` |
| `VELOCITY_BURST` | 6 đến 15 giao dịch trong vài phút | `HIGH_VELOCITY` |
| `NEW_PAYEE_LARGE` | Người nhận chưa từng giao dịch, số tiền lớn | `NEW_PAYEE_LARGE` |
| `ACCOUNT_DRAIN` | Chuyển đi hơn 90% số dư | `DRAIN_ACCOUNT` |
| `ODD_HOUR_LARGE` | Số tiền lớn vừa phải, từ 0 giờ đến 5 giờ | Không luật nào |
| `MULE_FAN_IN` | Một tài khoản `mule` nhận từ nhiều người gửi khác nhau trong 24 giờ rồi chuyển đi gần hết, tách thành 2 đến 3 lệnh | Không luật nào |
| `SUBTLE_COMBO` | Mỗi chỉ số chỉ hơi lệch, dưới ngưỡng của luật, nhưng lệch cùng lúc nhiều chỉ số | Không luật nào |

Ba loại cuối là phần luật cố định không bắt được. Đây là chỗ để kiểm chứng model có thêm giá trị hay không. Nếu chỉ sinh những loại mà luật bắt được thì phép so sánh không có ý nghĩa. Vì vậy từng giao dịch của ba loại này phải nằm dưới mọi ngưỡng ở mục 5:
- **`MULE_FAN_IN`:** mỗi lệnh chuyển đi nhỏ hơn 90% số dư lúc đó, tổng các lệnh vẫn gần hết số dư. Chuyển một lệnh hết số dư thì `DRAIN_ACCOUNT` bắt được. Mỗi lần nhận và mỗi lệnh chuyển đi dưới 20.000.000đ, vì người nhận đều là người mới.
- **`ODD_HOUR_LARGE`, `SUBTLE_COMBO`:** `amount_to_avg30` dưới 10, `tx_count_5m` dưới 5, chuyển cho người mới thì dưới 20.000.000đ, `drain_ratio` dưới 0,9.

**Gắn nhãn cho mẫu gồm nhiều giao dịch** (`VELOCITY_BURST`, `MULE_FAN_IN`):
- Mọi giao dịch của mẫu đều có `label = 1` và chung một `anomaly_group_id`. Với `MULE_FAN_IN` là cả các lần nhận tiền lẫn lần chuyển đi.
- Đánh giá đo recall ở hai mức (mục 8). **Theo giao dịch:** từng giao dịch có nhãn. **Theo mẫu:** một mẫu tính là bắt được nếu ít nhất một giao dịch của nó bị gắn cờ.
- Nhờ vậy 5 giao dịch đầu của `VELOCITY_BURST`, vốn không luật nào bắt được theo định nghĩa, không làm recall theo mẫu của luật thấp đi dù luật chạy đúng.

### 3.4. Chia tập

- Chia **theo thời gian** để không rò rỉ thông tin từ tương lai: 45 ngày đầu để huấn luyện, 15 ngày cuối để đánh giá.
- Isolation Forest là model không giám sát: huấn luyện không dùng `label`. `label` chỉ dùng để chọn ngưỡng và đánh giá.
- Chọn ngưỡng trên 5 ngày cuối của tập huấn luyện. Tập đánh giá không được dùng để chọn ngưỡng.

## 4. Đặc trưng

Tính tại thời điểm giao dịch, **chỉ dùng dữ liệu trước giao dịch đó**, không tính chính nó. Cùng một định nghĩa cho hai nơi:
- **offline:** Python, trên CSV
- **online:** SQL trong handler F6, trên bảng `transactions`, `ledger_entries`

| # | Tên | Định nghĩa | Ghi chú |
|---|---|---|---|
| 1 | `log_amount` | `ln(1 + amount)` | Giảm ảnh hưởng của số rất lớn |
| 2 | `amount_to_avg30` | `amount` chia trung bình số tiền chuyển đi trong 30 ngày trước | Chưa có giao dịch nào thì bằng 1 |
| 3 | `tx_count_5m` | Số giao dịch chuyển đi trong 5 phút trước | Dùng cho `HIGH_VELOCITY` |
| 4 | `tx_count_1h` | Số giao dịch chuyển đi trong 1 giờ trước | |
| 5 | `tx_count_24h` | Số giao dịch chuyển đi trong 24 giờ trước | |
| 6 | `is_new_payee` | 1 nếu chưa từng chuyển cho tài khoản nhận này | |
| 7 | `hour_sin`, `hour_cos` | Giờ trong ngày (giờ Việt Nam) đổi sang sin, cos | 23 giờ và 0 giờ gần nhau |
| 8 | `drain_ratio` | `amount` chia số dư ngay trước giao dịch | Xem ghi chú bên dưới |
| 9 | `recipient_fan_in_24h` | Số người gửi khác nhau tới tài khoản nhận trong 24 giờ trước | Bắt mẫu tài khoản trung gian ở lần nhận |
| 10 | `sender_fan_in_24h` | Số người gửi khác nhau đã chuyển vào **tài khoản gửi** trong 24 giờ trước | Bắt `MULE_FAN_IN` ở lần chuyển đi, khi tài khoản trung gian là người gửi |
| 11 | `account_age_days` | Số ngày từ lúc mở tài khoản gửi | |

**Định nghĩa chính xác** để Python và SQL không hiểu khác nhau. `t` là `created_at` của giao dịch đang chấm. **Mọi đặc trưng chỉ tính `type = 'transfer'`**, vì schema còn loại `deposit`; không lọc thì tiền nạp vào bị tính như một người gửi.

| Đặc trưng | Giao dịch được tính |
|---|---|
| `amount_to_avg30` | `completed`, cùng tài khoản gửi, `created_at` trong `[t − 720 giờ, t)` |
| `tx_count_5m`, `tx_count_1h`, `tx_count_24h` | Cùng tài khoản gửi, **`completed` và `failed`**, `created_at` trong `[t − khung, t)` |
| `is_new_payee` | Không có giao dịch `completed` nào trước `t` từ tài khoản gửi tới tài khoản nhận này, toàn bộ lịch sử |
| `recipient_fan_in_24h`, `sender_fan_in_24h` | `completed`, `COUNT(DISTINCT from_account_id)` của giao dịch vào tài khoản tương ứng, `created_at` trong `[t − 24 giờ, t)` |
| `hour_sin`, `hour_cos` | `h` là giờ nguyên 0 đến 23 theo `Asia/Ho_Chi_Minh`; `sin(2πh/24)`, `cos(2πh/24)` |
| `account_age_days` | `(t − accounts.created_at)` tính bằng giây chia 86400, số thực, không làm tròn |

- **30 ngày là đúng 720 giờ**, như `timedelta(days=30)` của Python. SQL viết `interval '720 hours'`, không viết `'30 days'`: cộng trừ theo ngày trên `timestamptz` phụ thuộc múi giờ của phiên kết nối, ở múi giờ có giờ mùa hè sẽ lệch 1 giờ.
- **Giá trị phụ cho luật, không gửi cho model:** `completed_count_30d`, số giao dịch được tính trong `amount_to_avg30` (cùng khung `[t − 720 giờ, t)`), dùng cho điều kiện K của `LARGE_AMOUNT`. `evaluate.py` tính đúng như vậy khi chấm luật offline (cấu hình A ở mục 8).
- **`drain_ratio`:** lấy `balance_after + amount` từ dòng sổ cái debit của chính giao dịch đang chấm để dựng lại số dư **trước** giao dịch. Cách này không vi phạm nguyên tắc chỉ dùng dữ liệu trước giao dịch.
- So sánh thời gian làm trong SQL theo `transactions.created_at`, không qua `Date` của JavaScript (quy ước của handler ở F5).
- Câu SQL dùng các index có sẵn `idx_transactions_from`, `idx_transactions_to`. `is_new_payee` viết bằng `EXISTS`.
- Danh sách và thứ tự đặc trưng cố định, lưu kèm model. Đổi đặc trưng thì phải tăng phiên bản model.
- **Kiểm tra khớp giữa hai nơi tính:** một bộ dữ liệu nhỏ cố định, tính đặc trưng bằng Python và bằng SQL, kết quả phải bằng nhau (sai số dưới 1e-6). Không kiểm tra điểm này thì model đánh giá tốt offline vẫn có thể chạy sai khi online.

## 5. Luật cố định (F6) dùng chung đặc trưng

| Mã luật | Điều kiện | Ngưỡng mặc định | `score` |
|---|---|---|---|
| `LARGE_AMOUNT` | `amount_to_avg30 >= A` và có ít nhất K giao dịch `completed` trong 30 ngày trước | A = 10, K = 3 | 60 |
| `HIGH_VELOCITY` | `tx_count_5m >= N` | N = 5 | 50 |
| `NEW_PAYEE_LARGE` | `is_new_payee = 1` và `amount >= M` | M = 20.000.000 | 70 |
| `DRAIN_ACCOUNT` | `drain_ratio >= D` và `amount >= D_min` | D = 0,9, D_min = 1.000.000 | 80 |
| `ML_ANOMALY` | `isAnomaly = true` từ dịch vụ chấm điểm (mục 7) | | `round(score × 100)` |

- **K = 3:** không có điều kiện này thì tài khoản chỉ có một giao dịch 10.000đ, lần sau chuyển 200.000đ (gấp 20 lần) cũng bị gắn cờ.
- **D_min:** không có điều kiện này thì sinh viên còn 50.000đ tiêu 46.000đ cũng bị gắn cờ, hồ sơ `student` sẽ sinh rất nhiều cảnh báo sai.
- **`HIGH_VELOCITY`** đếm các giao dịch **trước**, không tính giao dịch đang chấm, và **đếm cả `failed`**. Với N = 5 thì giao dịch thứ 6 trong 5 phút bị gắn cờ.
- `fraud_flags.score` theo thang 0 đến 100 cho mọi `rule_code`.
- **`ML_ANOMALY` có trong CHECK của `rule_code` ngay từ migration F6**, để bước 5 ở mục 12 không phải viết migration chỉ để sửa ràng buộc.
- Ngưỡng để trong cấu hình, không viết cứng trong code: `FRAUD_LARGE_AMOUNT_RATIO`, `FRAUD_LARGE_AMOUNT_MIN_HISTORY`, `FRAUD_VELOCITY_MAX_COUNT`, `FRAUD_NEW_PAYEE_MIN_AMOUNT`, `FRAUD_DRAIN_RATIO`, `FRAUD_DRAIN_MIN_AMOUNT`.
- **Khung 5 phút của `HIGH_VELOCITY` không cấu hình**, cố định theo đặc trưng `tx_count_5m`. Cho đổi khung thì luật và model sẽ đọc hai con số khác nhau.
- Mọi ngưỡng so bằng `>=`. Số tiền so chính xác tới đơn vị xu, không qua số thực. Điều kiện chính xác nằm ở hàm thuần `evaluateFraudRules` (`backend/src/fraud/fraud-rules.ts`), `evaluate.py` chấm theo đúng các điều kiện này.

## 6. Model

- `sklearn.ensemble.IsolationForest`: `n_estimators=200`, `max_samples=256`, `contamination="auto"`, `random_state=42`.
- Huấn luyện bằng `ai/train.py` trên tập huấn luyện. Lưu bằng `joblib` kèm metadata:

```json
{ "modelVersion": "if-2026.12.1", "features": ["log_amount", "..."], "threshold": 0.62,
  "trainedAt": "...", "trainRows": 37500, "dataSeed": 42 }
```

- **Điểm rủi ro:** `score = -score_samples(x)`, chuẩn hóa min-max theo giá trị nhỏ nhất và lớn nhất trên tập huấn luyện, rồi kẹp vào khoảng 0 đến 1. Điểm càng cao càng bất thường. Hai giá trị dùng để chuẩn hóa lưu trong metadata (`scoreNormalization`).
- **Ngưỡng:** chọn để model gắn cờ thêm không quá 5 trên 1.000 giao dịch bình thường **mà luật không bắt**, trên phần dữ liệu dành để chọn ngưỡng (mục 3.4). Lý do: mỗi cảnh báo tốn thời gian của Operator, nên số cảnh báo sai là ràng buộc chính. Giao dịch luật đã bắt thì Operator đằng nào cũng xem, model gắn thêm cờ không tốn thêm lượt xem, nên không tính. Với tải khoảng 10.000 giao dịch mỗi ngày, mức này là **khoảng 50 cảnh báo sai mỗi ngày thêm vào ngoài luật**.
  - Bản đầu tính trên mọi giao dịch bình thường. Kết quả đánh giá cho thấy cách đó đẩy ngưỡng lên quá cao vì phần đuôi điểm cao toàn là giao dịch luật đã bắt (chi lương hàng loạt), model gần như không bắt thêm được gì. Chi tiết ở [ai-danh-gia.md](ai-danh-gia.md) mục 2.
- File model không commit vào repo. Image của dịch vụ huấn luyện lại lúc build từ dữ liệu sinh với seed cố định, nên build lại vẫn ra đúng model đó.

## 7. Dịch vụ chấm điểm

Python 3.12, FastAPI. Code ở `ai/service/`, Dockerfile riêng, service `scoring` trong docker compose, **chỉ nghe trong mạng nội bộ của docker**, không mở cổng ra ngoài.

**`POST /score`**

```json
// request: đủ và đúng tên các đặc trưng ở mục 4
{ "log_amount": 16.52, "amount_to_avg30": 12.4, "tx_count_5m": 0, "tx_count_1h": 1,
  "tx_count_24h": 3, "is_new_payee": 1, "hour_sin": -0.71, "hour_cos": 0.71,
  "drain_ratio": 0.35, "recipient_fan_in_24h": 2, "sender_fan_in_24h": 0,
  "account_age_days": 120.5 }
// response 200
{ "score": 0.81, "threshold": 0.62, "isAnomaly": true, "modelVersion": "if-2026.12.1" }
```

- Thiếu đặc trưng, thừa đặc trưng hoặc sai kiểu thì `422`. Không đoán giá trị thay.
- Không nhận và không trả thông tin định danh (id tài khoản, tên, số tài khoản). Dịch vụ chỉ thấy các con số đặc trưng.

**`GET /health`** trả `{ "status": "ok", "modelVersion": "..." }`, dùng cho healthcheck của container.

**Phía worker gọi:**
- `fetch` có sẵn của Node kèm `AbortSignal.timeout(300)`, không thêm thư viện. Không thử lại trong cùng sự kiện.
- Lỗi mạng, timeout, `5xx` và response sai định dạng (thiếu `score`, sai kiểu) đều xử lý như dịch vụ lỗi: chỉ dùng luật, đếm cho bộ ngắt mạch (mục 2).
- `422` là lỗi lập trình (đặc trưng tính sai): ghi log mức `error` để sửa, **không ném lỗi**, sự kiện vẫn `done`.
- `isAnomaly = true` thì ghi `fraud_flags` với `rule_code = 'ML_ANOMALY'` và `score = round(score × 100)`.

## 8. Đánh giá

Script `ai/evaluate.py`, chạy lại ra đúng kết quả nhờ seed cố định. Kết quả ghi vào `docs/phase2/ai-danh-gia.md`.

**Ba cấu hình trên tập đánh giá:**
1. **A: chỉ luật.** Cảnh báo khi trúng ít nhất một luật.
2. **B: chỉ model.** Cảnh báo khi `score >= threshold`.
3. **C: luật kết hợp model.** Cảnh báo khi A hoặc B cảnh báo.

**Chỉ số cho mỗi cấu hình:**
- Precision, recall, F1.
- Số cảnh báo sai trên 1.000 giao dịch bình thường.
- **Recall theo từng `anomaly_type`**, để thấy model bắt thêm được loại nào mà luật bỏ sót. Đo ở hai mức theo giao dịch và theo mẫu (`anomaly_group_id`, mục 3.3).
- Đường precision và recall khi đổi ngưỡng của B.

**Đo thêm cho dịch vụ:**
- Latency p50, p95 của `/score` qua 1.000 lần gọi liên tiếp trên máy dev.
- Bộ nhớ của container.

**Cách đọc kết quả:** không đặt mục tiêu con số trước. Báo cáo trả lời 3 câu:
- C có tăng recall so với A không, tăng ở loại bất thường nào?
- Đổi lại, số cảnh báo sai tăng bao nhiêu?
- Với tải và chi phí của hệ thống, đánh đổi đó có đáng không?

Kết quả trên dữ liệu giả lập không suy ra được hiệu quả trên dữ liệu thật. Giới hạn này phải ghi rõ trong báo cáo.

## 9. ADR 008: vì sao luật kết hợp Isolation Forest, không dùng LLM

Dàn ý, viết sau khi có kết quả đánh giá:
- **Bối cảnh:** UC7 cần chấm điểm từng giao dịch, khoảng 10.000 giao dịch mỗi ngày, không được làm chậm chuyển tiền.
- **Các phương án:**
  1. chỉ luật
  2. luật kết hợp Isolation Forest
  3. model học có giám sát
  4. LLM đọc từng giao dịch
- **Chọn phương án 2.** Lý do:
  - Kết quả xác định, giải thích được bằng đặc trưng và luật.
  - Latency vài mili giây, chạy trên CPU, không tốn chi phí token.
  - Dữ liệu tài chính không gửi ra bên ngoài.
  - Không cần nhãn thật để huấn luyện.
- **Vì sao không chọn phương án 3:** không có nhãn gian lận thật.
- **Vì sao không chọn phương án 4:**
  - Kết quả không xác định, cùng giao dịch có thể ra kết quả khác nhau.
  - Chậm và tốn chi phí với từng giao dịch.
  - Khó kiểm toán.
  - Rủi ro lộ dữ liệu và prompt injection qua nội dung giao dịch (Bài 5: AI không phải lúc nào cũng là lời giải).
- **Đánh đổi:** model chỉ phát hiện điểm "lạ" so với hành vi chung, không hiểu ngữ cảnh; ngưỡng cần chỉnh khi hành vi người dùng thay đổi.

## 10. Giám sát

- Log mỗi lần chấm: `transactionId`, `modelVersion`, `score`, latency. Không log thông tin định danh.
- Đếm theo thời gian: số cảnh báo theo từng `rule_code`; số lần dịch vụ chấm điểm lỗi, tức số lần chỉ dùng luật; số lần bộ ngắt mạch mở; latency p95 của `/score`. Đưa vào dashboard tuần 10.
- Tỷ lệ `confirmed` trên tổng cảnh báo đã xử lý là thước đo precision thực tế, lấy từ kết quả Operator xử lý. Xem qua `GET /api/operator/fraud-flags/stats`, theo từng luật. Precision của `ML_ANOMALY` thấp hẳn so với luật thì cần chọn lại ngưỡng.
- Hàng đợi của Operator: `GET /api/operator/fraud-flags?status=open&sort=score`, cảnh báo điểm cao xử lý trước.

## 11. Cấu trúc thư mục

```
ai/
  data/generate.py      sinh dữ liệu giả lập (mục 3)
  features.py           tính đặc trưng offline (mục 4)
  rules.py              4 luật F6 bản Python, cho cấu hình A (mục 5, 8)
  model.py              Isolation Forest, chuẩn hóa điểm, lưu và đọc model (mục 6)
  train.py              huấn luyện, chọn ngưỡng, lưu model và metadata (mục 6)
  evaluate.py           đánh giá 3 cấu hình (mục 8)
  service/app.py        dịch vụ chấm điểm (mục 7)
  Dockerfile
  requirements.txt      phiên bản cố định
  tests/                test sinh dữ liệu, đặc trưng, API của dịch vụ
  tests/fixtures/       bộ dữ liệu nhỏ cố định cho kiểm tra khớp Python và SQL (mục 4), có commit
```

Cách chạy và tình trạng từng phần ở [ai/README.md](../../ai/README.md).

CI thêm job `ai`: cài thư viện, chạy test, build image.

## 12. Phân công và thứ tự

| # | Việc | Người làm | Cần có trước |
|---|---|---|---|
| 1 | Sinh dữ liệu giả lập (mục 3) | Nhật | Không |
| 1b | Script nạp CSV vào DB (mục 3.1) | Nhật | 1 |
| 2 | Đặc trưng offline và kiểm tra khớp với SQL (mục 4) | Miền, Nhật viết phần SQL trong handler F6 | 1, 1b |
| 3 | Huấn luyện, chọn ngưỡng (mục 6) | Miền | 1, 2 |
| 4 | Dịch vụ chấm điểm, Dockerfile, job CI (mục 7, 11) | Miền | 3 |
| 5 | Gọi dịch vụ từ handler F6, bộ ngắt mạch, ghi `ML_ANOMALY` (mục 2, 7) | Nhật | F6, 4 |
| 6 | Thêm service `scoring` vào docker compose, kiểm tra RAM trên máy chủ | Hiếu | 4 |
| 7 | Đánh giá, báo cáo (mục 8) | Miền | 3, 4 |
| 8 | ADR 008 (mục 9) | Miền | 7 |

Bước 1 đến 4 không phụ thuộc F6, làm song song với F6 được. F6 merge trước dịch vụ chấm điểm được, vì `SCORING_URL` để trống thì handler chỉ dùng luật (mục 2).

**Xong khi:**
- Dịch vụ chạy trong compose.
- Worker ghi được cảnh báo `ML_ANOMALY`.
- Tắt dịch vụ thì worker vẫn gắn cờ bằng luật.
- Có báo cáo đánh giá và ADR 008.

## 13. Đã chốt và còn mở

**Đã chốt** (review của Nhật trên PR #24):
- CSV có `status`, `failure_reason`, `balance_after_to`, `anomaly_group_id`; `created_at` theo UTC (mục 3.1).
- Gắn nhãn cả mẫu, đo recall theo giao dịch và theo mẫu (mục 3.3, 8).
- Thêm `tx_count_5m`, `sender_fan_in_24h`, bảng định nghĩa chính xác đặc trưng (mục 4).
- Ngưỡng F6, K = 3, D_min = 1.000.000, điểm theo luật, `ML_ANOMALY` có trong CHECK ngay từ đầu (mục 5).
- Bộ ngắt mạch, `SCORING_URL` để trống thì bỏ qua model, không chấm bù (mục 2).
- Nhật làm script nạp CSV vào DB (mục 12).

**Đã chốt sau đánh giá** (bước 7, [ai-danh-gia.md](ai-danh-gia.md)):
- Ngưỡng tính trên giao dịch bình thường mà luật không bắt, tối đa 5 cảnh báo sai thêm trên 1.000 (mục 6). Kết quả: recall của luật kết hợp model 0,558 so với 0,454 của riêng luật, thêm khoảng 5,5 cảnh báo sai trên 1.000.
- Worker (#40): `422` từ dịch vụ là lỗi phía worker, ghi log `error`, không tính cho bộ ngắt mạch. Các `4xx` khác tính là dịch vụ lỗi.

**Còn mở:**
- Gửi email cảnh báo có làm trong phạm vi này không. Hiện kiến trúc ghi là dự kiến, chưa có người làm.
