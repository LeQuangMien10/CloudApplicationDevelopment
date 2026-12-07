# Đánh giá phát hiện bất thường: luật, Isolation Forest và kết hợp

Báo cáo cho bước 7 ở [ai.md](ai.md) mục 12, theo cách đo ở mục 8. Số liệu chạy lại được:

```bash
cd ai
python data/generate.py --seed 42 --out data/out
python features.py --data data/out --out data/out/features.csv
python evaluate.py --features data/out/features.csv --data-seed 42 --out data/out/evaluation.json
```

**Giới hạn quan trọng nhất:** toàn bộ số liệu đo trên dữ liệu giả lập do nhóm tự sinh (mục 3). Kết quả chỉ cho biết cách kết hợp có hợp lý hay không. Hiệu quả trên giao dịch thật cần đo lại khi có dữ liệu thật.

## 1. Dữ liệu và cách đo

- Seed 42: 1.000 tài khoản, 60 ngày, 47.746 giao dịch completed.
- Chia theo thời gian (mục 3.4):
  - Huấn luyện: 45 ngày đầu, 36.607 dòng, không dùng nhãn.
  - Chọn ngưỡng: 5 ngày cuối của phần huấn luyện, 3.652 dòng.
  - Đánh giá: 15 ngày cuối, 11.139 dòng, trong đó 240 giao dịch bất thường.
- Ba cấu hình:
  - **A:** chỉ luật, cảnh báo khi trúng ít nhất một luật F6.
  - **B:** chỉ model, `score >= threshold`.
  - **C:** luật hoặc model, giống cách worker chạy thật sau #40.
- Chỉ chấm giao dịch completed. Giao dịch failed không có đặc trưng, giống handler F6.
- Recall đo ở hai mức (mục 3.3): theo giao dịch, và theo mẫu (một mẫu tính là bắt được nếu ít nhất một giao dịch của mẫu bị gắn cờ).

## 2. Phát hiện chính: đổi cách chọn ngưỡng

Spec ban đầu (mục 6) chọn ngưỡng sao cho model gắn cờ không quá 5 trên 1.000 giao dịch bình thường. Kết quả với cách này:

| Seed 42 | Recall | Recall theo mẫu | Cảnh báo sai / 1.000 | Precision |
|---|---|---|---|---|
| A: chỉ luật | 0,454 | 0,535 | 32,8 | 0,233 |
| B: chỉ model, cách chọn ngưỡng ban đầu | 0,021 | 0,029 | 12,1 | 0,036 |
| C: luật hoặc model, cách chọn ngưỡng ban đầu | 0,454 | 0,535 | 32,8 | 0,233 |

Model gần như không bắt được gì, C không khác A. Nhưng **model không kém**: AUC của điểm model trên tập đánh giá là **0,951**, từng loại bất thường đều từ 0,926 trở lên (mục 4). Vấn đề nằm ở ngưỡng:

- Dữ liệu bình thường cố ý có giao dịch trúng luật (mục 3.2): công ty chi lương hàng loạt, merchant chuyển khoản lớn. Đây cũng là những giao dịch lạ nhất với model, nên chiếm phần đuôi điểm cao.
- Ngưỡng chọn trên mọi giao dịch bình thường vì vậy bị đẩy lên rất cao (0,8595). Cả 132 giao dịch bình thường mà model gắn cờ trên tập đánh giá **đều là giao dịch luật đã bắt**.
- 5 ngày chọn ngưỡng (10/10 đến 15/10) không có ngày trả lương, còn 15 ngày đánh giá thì có. Cảnh báo sai trên tập đánh giá gấp hơn 2 lần mục tiêu (12,1 so với 5).

**Cách chọn mới:** ngưỡng chọn sao cho model gắn cờ **thêm** không quá 5 trên 1.000 giao dịch bình thường **mà luật không bắt**.
- Lý do: ở cấu hình C, giao dịch luật đã bắt thì Operator đằng nào cũng xem. Model gắn thêm cờ vào đó không tốn thêm lượt xem nào. Chi phí thật của model chỉ là phần cảnh báo sai nằm ngoài luật.
- Nhờ loại phần đuôi luật đã bắt ra khỏi tập chọn ngưỡng, ngưỡng cũng không còn phụ thuộc 5 ngày đó có ngày trả lương hay không.
- Đã sửa `ai/train.py` (`threshold_rows`), metadata của model ghi `thresholdBasis: normal-without-rule-hit`.

## 3. Kết quả với cách chọn ngưỡng mới

### 3.1. Ba cấu hình, seed 42

Ngưỡng 0,5614. Model gắn cờ thêm ngoài luật 5,5 trên 1.000 giao dịch bình thường của tập đánh giá.

| Cấu hình | Precision | Recall | F1 | Cảnh báo sai / 1.000 | Recall theo mẫu |
|---|---|---|---|---|---|
| A: chỉ luật | 0,233 | 0,454 | 0,308 | 32,8 | 0,535 |
| B: chỉ model | 0,220 | 0,475 | 0,301 | 37,1 | 0,512 |
| **C: luật hoặc model** | **0,243** | **0,558** | **0,338** | **38,4** | **0,622** |

### 3.2. Recall theo loại bất thường (theo giao dịch / theo mẫu)

| Loại | Luật nào bắt | Số trong tập đánh giá | A | B | C |
|---|---|---|---|---|---|
| `ACCOUNT_DRAIN` | `DRAIN_ACCOUNT` | 29 | 1,00 / 1,00 | 0,97 / 0,97 | 1,00 / 1,00 |
| `LARGE_SPIKE` | `LARGE_AMOUNT` | 30 | 1,00 / 1,00 | 0,43 / 0,43 | 1,00 / 1,00 |
| `NEW_PAYEE_LARGE` | `NEW_PAYEE_LARGE` | 29 | 1,00 / 1,00 | 0,97 / 0,97 | 1,00 / 1,00 |
| `VELOCITY_BURST` | `HIGH_VELOCITY` | 41 giao dịch, 4 mẫu | 0,51 / 1,00 | 0,56 / 1,00 | 0,59 / 1,00 |
| `MULE_FAN_IN` | Không luật nào | 35 giao dịch, 4 mẫu | 0,00 / 0,00 | 0,31 / 1,00 | **0,31 / 1,00** |
| `SUBTLE_COMBO` | Không luật nào | 39 | 0,00 / 0,00 | 0,28 / 0,28 | **0,28 / 0,28** |
| `ODD_HOUR_LARGE` | Không luật nào | 37 | 0,00 / 0,00 | 0,00 / 0,00 | 0,00 / 0,00 |

- Luật bắt trọn 4 loại nó được thiết kế để bắt. Model không thay được luật ở các loại này, ví dụ chỉ bắt 43% `LARGE_SPIKE`.
- Model đóng góp ở hai loại luật bỏ sót: bắt được cả 4 mẫu `MULE_FAN_IN` (mỗi mẫu ít nhất một giao dịch) và 28% `SUBTLE_COMBO`.
- `ODD_HOUR_LARGE` chưa bắt được ở mức ngưỡng này. Điểm trung vị của loại này 0,418, dưới ngưỡng 0,5614.

### 3.3. Đổi mức cảnh báo sai

Mỗi mức chọn ngưỡng lại trên 5 ngày chọn ngưỡng, rồi đo trên tập đánh giá.

| Mức chọn ngưỡng | Ngưỡng | Sai thêm ngoài luật / 1.000 | C recall | C theo mẫu | C sai / 1.000 | C precision | MULE / ODD / SUBTLE |
|---|---|---|---|---|---|---|---|
| 1 / 1.000 | 0,7148 | 0,6 | 0,463 | 0,541 | 33,5 | 0,233 | 0,06 / 0,00 / 0,00 |
| 2,5 / 1.000 | 0,6528 | 2,1 | 0,487 | 0,552 | 35,0 | 0,235 | 0,23 / 0,00 / 0,00 |
| **5 / 1.000** | **0,5614** | **5,5** | **0,558** | **0,622** | **38,4** | **0,243** | **0,31 / 0,00 / 0,28** |
| 10 / 1.000 | 0,4869 | 11,9 | 0,671 | 0,733 | 44,8 | 0,248 | 0,37 / 0,08 / 0,69 |
| 20 / 1.000 | 0,4212 | 21,4 | 0,804 | 0,890 | 54,2 | 0,246 | 0,40 / 0,49 / 1,00 |
| 50 / 1.000 | 0,3381 | 46,0 | 0,917 | 0,983 | 78,8 | 0,204 | 0,60 / 0,92 / 1,00 |

Precision của C giữ quanh 0,23 đến 0,25 cho tới mức 20 trên 1.000: mỗi cảnh báo thêm của model có tỷ lệ đúng xấp xỉ cảnh báo của luật.

### 3.4. Kiểm tra trên seed khác

Sinh lại dữ liệu với seed 7 và 2026, giữ nguyên mọi tham số. Mức 5 trên 1.000:

| Seed | A recall | C recall | A theo mẫu | C theo mẫu | Sai thêm ngoài luật / 1.000 | A precision | C precision |
|---|---|---|---|---|---|---|---|
| 42 | 0,454 | 0,558 | 0,535 | 0,622 | 5,5 | 0,233 | 0,243 |
| 7 | 0,451 | 0,695 | 0,535 | 0,785 | 8,8 | 0,194 | 0,233 |
| 2026 | 0,443 | 0,573 | 0,535 | 0,663 | 5,4 | 0,265 | 0,282 |

- Cả 3 seed: C tăng recall 10 đến 24 điểm, recall theo mẫu 9 đến 25 điểm, precision không giảm.
- Cảnh báo sai thêm trên tập đánh giá có lúc vượt mục tiêu (8,8 ở seed 7). 5 ngày chọn ngưỡng chỉ có khoảng 3.500 giao dịch bình thường, tức ngưỡng dựa trên khoảng 17 dòng có điểm cao nhất, nên dao động là đương nhiên.
- Cách chọn ngưỡng ban đầu cho kết quả rất khác nhau giữa các seed: ở seed 7 gần như trùng cách mới (C recall 0,690), ở seed 42 và 2026 thì model gần như vô dụng (0,454 và 0,447). Nó phụ thuộc 5 ngày chọn ngưỡng có ngày trả lương hay không.

## 4. Model phân biệt các loại tốt tới đâu

AUC của điểm model, từng loại so với giao dịch bình thường, seed 42:

| Loại | AUC | Trung vị điểm |
|---|---|---|
| Tất cả | 0,951 | |
| `ACCOUNT_DRAIN` | 0,980 | 0,785 |
| `NEW_PAYEE_LARGE` | 0,972 | 0,665 |
| `LARGE_SPIKE` | 0,960 | 0,543 |
| `SUBTLE_COMBO` | 0,959 | 0,520 |
| `ODD_HOUR_LARGE` | 0,942 | 0,418 |
| `VELOCITY_BURST` | 0,933 | 0,593 |
| `MULE_FAN_IN` | 0,926 | 0,354 |
| Bình thường | | 0,124 |

Model xếp bất thường cao hơn bình thường khá tốt ở mọi loại. Recall thấp ở một số loại là do ràng buộc cảnh báo sai: nới ngưỡng thì các loại này lên nhanh (mục 3.3).

## 5. Dịch vụ chấm điểm

Image build từ `ai/Dockerfile`, model `if-2026.12.1` huấn luyện lúc build trên dữ liệu seed 42. Bước huấn luyện trong build mất khoảng 9 giây, ra đúng ngưỡng 0,5614 như khi chạy trên máy.

Đo trên máy dev (Windows, Docker Desktop), 1.000 lần gọi `POST /score` liên tiếp với đặc trưng lấy ngẫu nhiên từ dữ liệu giả lập:

| Chỉ số | Giá trị |
|---|---|
| p50 | 14,3 ms |
| p95 | 20,1 ms |
| p99 | 23,9 ms |
| Lớn nhất | 152,5 ms (lần gọi đầu) |
| RAM của container | khoảng 98 MB |
| Kích thước image | khoảng 570 MB |

Timeout của worker là 300 ms (#40), p99 còn cách xa. Đã chạy thử worker với dịch vụ thật khi review #40: dịch vụ tắt thì worker vẫn gắn cờ bằng luật.

## 6. Trả lời ba câu hỏi của mục 8

**C có tăng recall so với A không, tăng ở loại nào?**
Có. Ở mức 5 trên 1.000, recall tăng từ 0,454 lên 0,558, recall theo mẫu từ 0,535 lên 0,622. Phần tăng nằm ở `MULE_FAN_IN` (bắt được cả 4 mẫu), `SUBTLE_COMBO` (28%) và một phần `VELOCITY_BURST`, đều là chỗ luật bỏ sót. `ODD_HOUR_LARGE` cần nới ngưỡng mới bắt được.

**Đổi lại cảnh báo sai tăng bao nhiêu?**
Khoảng 5,5 trên 1.000 giao dịch bình thường, dao động tới 8,8 tùy dữ liệu. Với tải khoảng 10.000 giao dịch mỗi ngày là thêm khoảng 55 cảnh báo sai mỗi ngày cho Operator. Precision không giảm.

**Với tải và chi phí của hệ thống, đánh đổi có đáng không?**
Đáng, ở mức ngưỡng mặc định:
- Model chạy nền sau khi giao dịch đã commit, không làm chậm chuyển tiền. Dịch vụ tắt thì vẫn còn luật.
- Chi phí chạy là một container khoảng 100 MB RAM, mỗi lần chấm khoảng 15 ms, không tốn chi phí theo lượt gọi.
- Đổi lại bắt được những mẫu tài khoản trung gian nhận rồi chuyển tiền mà luật cố định không bắt được.

Nên giữ mức 5 trên 1.000. Nếu Operator có thêm thời gian xem, tăng lên 10 trên 1.000 thì recall theo mẫu lên 0,733.

## 7. Giới hạn

- Dữ liệu giả lập do nhóm tự sinh, model và luật cùng dựa trên cùng giả định về hành vi. Trên dữ liệu thật, phân bố và tỷ lệ bất thường sẽ khác.
- Tập đánh giá chỉ có 4 mẫu `MULE_FAN_IN` và 4 mẫu `VELOCITY_BURST`, nên recall theo mẫu của hai loại này dao động mạnh.
- Cảnh báo sai của luật (32,8 trên 1.000) cao vì dữ liệu cố ý có nhiều giao dịch bình thường trúng luật. Con số này không phản ánh luật trên dữ liệu thật.
- Ngưỡng chọn trên 5 ngày, khoảng 3.500 giao dịch bình thường: cảnh báo sai thực tế có thể lệch khỏi mục tiêu như ở seed 7.
- Model không học lại theo thời gian. Hành vi người dùng đổi thì phải huấn luyện và chọn ngưỡng lại.
- Nhãn ở đây có ngay lúc sinh dữ liệu. Thực tế nhãn gian lận đến trễ vài tuần, qua khiếu nại và tra soát, nên ngưỡng không thể chọn ngay bằng nhãn như ở đây. Khi chạy thật, thước đo sớm nhất là kết quả Operator xác nhận hay bác bỏ cảnh báo (ai.md mục 10).

## 8. Đối chiếu với nghiệp vụ ngân hàng

**Phạm vi: giám sát sau giao dịch.** Hệ thống chấm điểm sau khi tiền đã chuyển, qua outbox và worker (ADR 003, ADR 007). Cách này giống giám sát giao dịch phục vụ phòng chống rửa tiền: phát hiện để Operator điều tra, khóa tài khoản, tra soát. Nó **không ngăn được** tiền đi trong một vụ lừa đảo chuyển khoản. Ngân hàng ở Việt Nam chặn loại này **trước** khi chuyển:
- Quyết định 2345/QĐ-NHNN: chuyển từ 10 triệu đồng một lần hoặc trên 20 triệu đồng một ngày phải xác thực sinh trắc học.
- Hệ thống SIMO của Ngân hàng Nhà nước: tài khoản nhận nằm trong danh sách nghi lừa đảo thì app cảnh báo, ngân hàng có thể đòi xác thực thêm hoặc chặn. Khách vẫn là người quyết định có chuyển tiếp hay không.

**Tiêu chí phát hiện giao dịch bất thường ở Điều 15 Thông tư 50/2024/TT-NHNN:**

| Tiêu chí | Trong hệ thống |
|---|---|
| Thời gian | Có: `hour_sin`, `hour_cos`, loại `ODD_HOUR_LARGE` |
| Tần suất | Có: `tx_count_5m`, `tx_count_1h`, `tx_count_24h`, luật `HIGH_VELOCITY` |
| Số tiền | Có: `log_amount`, `amount_to_avg30`, `drain_ratio`, luật `LARGE_AMOUNT`, `DRAIN_ACCOUNT`, hạn mức 1 tỷ đồng mỗi giao dịch |
| Số lần đăng nhập sai | Có khóa đăng nhập (F9), nhưng chưa đưa vào chấm điểm giao dịch |
| Vị trí địa lý | Chưa có |

**Cách vận hành đã khớp với thực tế:**
- Luật kết hợp model. Ngưỡng đặt theo số cảnh báo sai mà Operator phải xem thêm, cùng tinh thần với cách ngân hàng đặt model lên trên hệ thống luật để giảm cảnh báo sai.
- Kết quả xác định, model có phiên bản, build lại ra đúng model, có báo cáo thử nhiều ngưỡng: đủ để giải thích và kiểm tra lại.
- Có người duyệt (Operator xác nhận hoặc bác bỏ), lỗi chấm điểm không làm hỏng chuyển tiền.
- Hàng đợi cảnh báo xếp được theo điểm rủi ro, và precision thực tế theo từng luật lấy từ quyết định của Operator (`GET /api/operator/fraud-flags?sort=score`, `GET /api/operator/fraud-flags/stats`).

**Chưa làm, để hướng phát triển:**
- Kiểm tra trước khi chuyển: tài khoản nhận đã có cảnh báo được xác nhận thì hiện cảnh báo cho người gửi, theo kiểu SIMO. Điểm rủi ro cao thì đòi OTP thêm, dùng lại luồng OTP của F11.
- Chấm điểm theo tài khoản thay vì từng giao dịch. Tài khoản trung gian thường lộ ra qua cả chuỗi giao dịch nhiều bước, phân tích đồ thị bắt tốt hơn. Ở đây model bắt đủ 4/4 mẫu `MULE_FAN_IN` theo mẫu nhưng chỉ 31% theo giao dịch.
- Thêm đặc trưng số lần đăng nhập sai trước giao dịch. "Đăng nhập sai nhiều lần rồi chuyển gần hết tiền" là dấu hiệu chiếm đoạt tài khoản. Bảng `login_attempts` đã có, nhưng phải sửa cả SQL, Python, fixture và huấn luyện lại.
- Phân nhóm khách hàng. Ngân hàng tách cá nhân và doanh nghiệp, có danh sách trả lương đã biết, nên các đợt chi lương không thành cảnh báo. Đây là nguồn chính của 32,8 cảnh báo sai trên 1.000 của luật.
- Báo cáo giao dịch từ 400 triệu đồng lên Ngân hàng Nhà nước (Quyết định 11/2023/QĐ-TTg). Đây là nghĩa vụ phòng chống rửa tiền, khác với phát hiện bất thường.
