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
    W->>S: POST /score (đặc trưng), timeout 300 ms
    alt Dịch vụ trả kết quả
        S-->>W: score, isAnomaly, modelVersion
    else Lỗi hoặc quá thời gian
        W->>W: Bỏ qua model, chỉ dùng luật, ghi log
    end
    W->>DB: Ghi fraud_flags cho mỗi luật trúng và ML_ANOMALY nếu có, cùng transaction đánh dấu sự kiện done
```

- Handler chạy trong transaction của worker (F5). Ghi `fraud_flags` bằng `INSERT ... ON CONFLICT DO NOTHING` theo unique `(transaction_id, rule_code)`, nên xử lý lại không tạo cảnh báo trùng.
- **Dịch vụ chấm điểm lỗi thì handler không ném lỗi.** Ném lỗi sẽ làm worker thử lại cả sự kiện, trong khi luật vẫn chạy được. Handler ghi log `scoring_unavailable` và chỉ dùng kết quả của luật.

## 3. Dữ liệu giả lập

### 3.1. Cách sinh

Script Python `ai/data/generate.py`, seed cố định để chạy lại ra đúng dữ liệu. Output dạng CSV trong `ai/data/out/` (không commit, sinh lại khi cần):

| File | Cột |
|---|---|
| `accounts.csv` | `account_id`, `account_number`, `profile` (`salaried`, `student`, `merchant`, `employer`, `mule`), `opened_at`, `opening_balance` |
| `transactions.csv` | `transaction_id`, `from_account_id`, `to_account_id`, `amount`, `created_at`, `balance_after_from`, `label` (0 bình thường, 1 bất thường), `anomaly_type` (rỗng nếu bình thường) |

- Quy mô mặc định: 1.000 tài khoản, 60 ngày, khoảng 50.000 giao dịch. Chỉnh bằng tham số dòng lệnh.
- Số tiền là VND, làm tròn tới đơn vị đồng, ghi dạng chuỗi như API (`"1500000.00"`).
- Số dư được tính tuần tự theo thời gian, không cho số dư âm. Như vậy `balance_after_from` và đặc trưng về số dư là thật, không phải số ngẫu nhiên.

### 3.2. Hành vi bình thường

| Hồ sơ | Hành vi |
|---|---|
| `salaried` | Nhận lương mỗi tháng từ một tài khoản `employer`. Trả hóa đơn cố định đầu tháng. Chuyển tiền nhỏ cho 3 đến 8 người quen, lặp lại. Mua hàng ở các tài khoản `merchant` |
| `student` | Nhận tiền từ 1 đến 2 người thân. Chi tiêu nhỏ, nhiều lần |
| `merchant` | Nhận nhiều khoản nhỏ từ nhiều người. Thỉnh thoảng chuyển một khoản lớn sang tài khoản quen |
| `employer` | Chi lương hàng loạt vào một ngày cố định mỗi tháng |

Giờ giao dịch theo phân bố ngày đêm: tập trung từ 8 giờ đến 22 giờ, rất ít từ 0 giờ đến 5 giờ.

### 3.3. Mẫu bất thường có nhãn

Tỷ lệ bất thường mặc định khoảng 2% số giao dịch. Mỗi giao dịch bất thường có `label = 1` và đúng một `anomaly_type`:

| `anomaly_type` | Mô tả | Luật F6 nào có thể bắt |
|---|---|---|
| `LARGE_SPIKE` | Số tiền gấp 10 đến 50 lần trung bình 30 ngày của tài khoản | `LARGE_AMOUNT` |
| `VELOCITY_BURST` | 6 đến 15 giao dịch trong vài phút | `HIGH_VELOCITY` |
| `NEW_PAYEE_LARGE` | Người nhận chưa từng giao dịch, số tiền lớn | `NEW_PAYEE_LARGE` |
| `ACCOUNT_DRAIN` | Chuyển đi hơn 90% số dư | `DRAIN_ACCOUNT` |
| `ODD_HOUR_LARGE` | Số tiền lớn vừa phải, từ 0 giờ đến 5 giờ | Không luật nào |
| `MULE_FAN_IN` | Một tài khoản `mule` nhận từ nhiều người gửi khác nhau trong 24 giờ rồi chuyển đi gần hết | Không luật nào |
| `SUBTLE_COMBO` | Mỗi chỉ số chỉ hơi lệch, dưới ngưỡng của luật, nhưng lệch cùng lúc nhiều chỉ số | Không luật nào |

Ba loại cuối là phần luật cố định không bắt được. Đây là chỗ để kiểm chứng model có thêm giá trị hay không. Nếu chỉ sinh những loại mà luật bắt được thì phép so sánh không có ý nghĩa.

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
| 3 | `tx_count_1h` | Số giao dịch chuyển đi trong 1 giờ trước | |
| 4 | `tx_count_24h` | Số giao dịch chuyển đi trong 24 giờ trước | |
| 5 | `is_new_payee` | 1 nếu chưa từng chuyển cho tài khoản nhận này | |
| 6 | `hour_sin`, `hour_cos` | Giờ trong ngày (giờ Việt Nam) đổi sang sin, cos | 23 giờ và 0 giờ gần nhau |
| 7 | `drain_ratio` | `amount` chia số dư ngay trước giao dịch | Lấy từ `balance_after` của dòng sổ cái debit cộng `amount` |
| 8 | `recipient_fan_in_24h` | Số người gửi khác nhau tới tài khoản nhận trong 24 giờ trước | Bắt mẫu tài khoản trung gian |
| 9 | `account_age_days` | Số ngày từ lúc mở tài khoản gửi | |

- So sánh thời gian làm trong SQL theo `transactions.created_at`, không qua `Date` của JavaScript (quy ước của handler ở F5).
- Danh sách và thứ tự đặc trưng cố định, lưu kèm model. Đổi đặc trưng thì phải tăng phiên bản model.
- **Kiểm tra khớp giữa hai nơi tính:** một bộ dữ liệu nhỏ cố định, tính đặc trưng bằng Python và bằng SQL, kết quả phải bằng nhau (sai số dưới 1e-6). Không kiểm tra điểm này thì model đánh giá tốt offline vẫn có thể chạy sai khi online.

## 5. Luật cố định (F6) dùng chung đặc trưng

| Mã luật | Điều kiện | Ngưỡng mặc định |
|---|---|---|
| `LARGE_AMOUNT` | `amount_to_avg30 >= A` | A = 10 |
| `HIGH_VELOCITY` | Số giao dịch trong 5 phút trước `>= N` | N = 5 |
| `NEW_PAYEE_LARGE` | `is_new_payee = 1` và `amount >= M` | M = 20.000.000 |
| `DRAIN_ACCOUNT` | `drain_ratio >= 0,9` | |

Ngưỡng để trong cấu hình (biến môi trường), không viết cứng trong code.

## 6. Model

- `sklearn.ensemble.IsolationForest`: `n_estimators=200`, `max_samples=256`, `contamination="auto"`, `random_state=42`.
- Huấn luyện bằng `ai/train.py` trên tập huấn luyện. Lưu bằng `joblib` kèm metadata:

```json
{ "modelVersion": "if-2026.12.1", "features": ["log_amount", "..."], "threshold": 0.62,
  "trainedAt": "...", "trainRows": 37500, "dataSeed": 42 }
```

- **Điểm rủi ro:** `score = -score_samples(x)`, chuẩn hóa về khoảng 0 đến 1 theo phân bố trên tập huấn luyện. Điểm càng cao càng bất thường.
- **Ngưỡng:** chọn để tỷ lệ cảnh báo sai không quá 5 trên 1.000 giao dịch bình thường, trên phần dữ liệu dành để chọn ngưỡng (mục 3.4). Lý do: mỗi cảnh báo tốn thời gian của Operator, nên số cảnh báo sai là ràng buộc chính.
- File model không commit vào repo. Image của dịch vụ huấn luyện lại lúc build từ dữ liệu sinh với seed cố định, nên build lại vẫn ra đúng model đó.

## 7. Dịch vụ chấm điểm

Python 3.12, FastAPI. Code ở `ai/service/`, Dockerfile riêng, service `scoring` trong docker compose, **chỉ nghe trong mạng nội bộ của docker**, không mở cổng ra ngoài.

**`POST /score`**

```json
// request: đủ và đúng tên các đặc trưng ở mục 4
{ "log_amount": 16.52, "amount_to_avg30": 12.4, "tx_count_1h": 1, "tx_count_24h": 3,
  "is_new_payee": 1, "hour_sin": -0.71, "hour_cos": 0.71, "drain_ratio": 0.35,
  "recipient_fan_in_24h": 2, "account_age_days": 120 }
// response 200
{ "score": 0.81, "threshold": 0.62, "isAnomaly": true, "modelVersion": "if-2026.12.1" }
```

- Thiếu đặc trưng, thừa đặc trưng hoặc sai kiểu thì `422`. Không đoán giá trị thay.
- Không nhận và không trả thông tin định danh (id tài khoản, tên, số tài khoản). Dịch vụ chỉ thấy các con số đặc trưng.

**`GET /health`** trả `{ "status": "ok", "modelVersion": "..." }`, dùng cho healthcheck của container.

**Phía worker gọi:**
- Timeout 300 ms, không thử lại trong cùng sự kiện.
- Lỗi mạng, timeout, `5xx` thì chỉ dùng luật (mục 2).
- `422` là lỗi lập trình (đặc trưng tính sai), ghi log mức `error` để sửa.
- `isAnomaly = true` thì ghi `fraud_flags` với `rule_code = 'ML_ANOMALY'` và `score`.

## 8. Đánh giá

Script `ai/evaluate.py`, chạy lại ra đúng kết quả nhờ seed cố định. Kết quả ghi vào `docs/phase2/ai-danh-gia.md`.

**Ba cấu hình trên tập đánh giá:**
1. **A: chỉ luật.** Cảnh báo khi trúng ít nhất một luật.
2. **B: chỉ model.** Cảnh báo khi `score >= threshold`.
3. **C: luật kết hợp model.** Cảnh báo khi A hoặc B cảnh báo.

**Chỉ số cho mỗi cấu hình:**
- Precision, recall, F1.
- Số cảnh báo sai trên 1.000 giao dịch bình thường.
- **Recall theo từng `anomaly_type`**, để thấy model bắt thêm được loại nào mà luật bỏ sót.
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
- Đếm theo thời gian: số cảnh báo theo từng `rule_code`; số lần dịch vụ chấm điểm lỗi, tức số lần chỉ dùng luật; latency p95 của `/score`. Đưa vào dashboard tuần 10.
- Tỷ lệ `confirmed` trên tổng cảnh báo đã xử lý là thước đo precision thực tế, lấy từ kết quả Operator xử lý.

## 11. Cấu trúc thư mục

```
ai/
  data/generate.py      sinh dữ liệu giả lập (mục 3)
  features.py           tính đặc trưng offline (mục 4)
  train.py              huấn luyện, chọn ngưỡng, lưu model và metadata (mục 6)
  evaluate.py           đánh giá 3 cấu hình (mục 8)
  service/app.py        dịch vụ chấm điểm (mục 7)
  Dockerfile
  requirements.txt      phiên bản cố định
  tests/                test sinh dữ liệu, đặc trưng, API của dịch vụ
```

CI thêm job `ai`: cài thư viện, chạy test, build image.

## 12. Phân công và thứ tự

| # | Việc | Người làm | Cần có trước |
|---|---|---|---|
| 1 | Sinh dữ liệu giả lập (mục 3) | Nhật | Không |
| 2 | Đặc trưng offline và kiểm tra khớp với SQL (mục 4) | Miền, Nhật viết phần SQL trong handler F6 | 1 |
| 3 | Huấn luyện, chọn ngưỡng (mục 6) | Miền | 1, 2 |
| 4 | Dịch vụ chấm điểm, Dockerfile, job CI (mục 7, 11) | Miền | 3 |
| 5 | Gọi dịch vụ từ handler F6, ghi `ML_ANOMALY` (mục 2, 7) | Nhật | F6, 4 |
| 6 | Thêm service `scoring` vào docker compose, kiểm tra RAM trên máy chủ | Hiếu | 4 |
| 7 | Đánh giá, báo cáo (mục 8) | Miền | 3, 4 |
| 8 | ADR 008 (mục 9) | Miền | 7 |

Bước 1 đến 4 không phụ thuộc F6, làm song song với F6 được.

**Xong khi:**
- Dịch vụ chạy trong compose.
- Worker ghi được cảnh báo `ML_ANOMALY`.
- Tắt dịch vụ thì worker vẫn gắn cờ bằng luật.
- Có báo cáo đánh giá và ADR 008.

## 13. Cần chốt trước khi làm

- Ngưỡng của các luật F6 (mục 5) và ràng buộc tối đa 5 cảnh báo sai trên 1.000 giao dịch (mục 6).
- Gửi email cảnh báo có làm trong phạm vi này không. Hiện kiến trúc ghi là dự kiến, chưa có người làm.
