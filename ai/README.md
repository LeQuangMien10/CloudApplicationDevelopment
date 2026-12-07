# AI: luật kết hợp Isolation Forest

Spec ở [docs/phase2/ai.md](../docs/phase2/ai.md). Thư mục này có phần chạy offline (đặc trưng, huấn luyện, đánh giá) và dịch vụ chấm điểm.

## Tình trạng theo ai.md mục 12

| # | Việc | Tình trạng |
|---|---|---|
| 1 | Sinh dữ liệu giả lập | Xong `data/generate.py`, xem bên dưới |
| 1b | Nạp CSV vào DB, e2e so khớp | Xong: `backend/test/support/load-ai-csv.ts`, `backend/test/ai-feature-parity.e2e-spec.ts` |
| 2 | Đặc trưng offline, kiểm tra khớp với SQL | Xong `features.py` và fixture. Kiểm tra khớp chạy tự động trong e2e của backend, xem bên dưới |
| 3 | Huấn luyện, chọn ngưỡng | Xong: `train.py --features`, ngưỡng tính trên giao dịch bình thường mà luật không bắt |
| 4 | Dịch vụ chấm điểm, Dockerfile, job CI | Xong, image huấn luyện model `if-2026.12.1` trên dữ liệu giả lập seed 42 lúc build |
| 5 | Worker gọi dịch vụ, bộ ngắt mạch, ghi `ML_ANOMALY` | Xong: `HttpFraudScorer` trong `backend/src/fraud/fraud-scorer.ts`, e2e `backend/test/fraud-scoring.e2e-spec.ts` |
| 6 | Service `scoring` trong docker compose | Xong (#44): `docker compose up -d --build` chạy kèm `scoring` |
| 7, 8 | Đánh giá, ADR 008 | Xong: `evaluate.py`, [ai-danh-gia.md](../docs/phase2/ai-danh-gia.md), [ADR 008](../docs/adr/008-luat-ket-hop-isolation-forest.md) |

**Model trong image** (`if-2026.12.1`): Dockerfile sinh dữ liệu giả lập seed 42, tính đặc trưng rồi huấn luyện, khoảng 9 giây. Cùng seed và cùng phiên bản thư viện thì ra đúng model đó, ngưỡng 0,5614.

**Model tạm** (`train.py --dev`, `modelVersion = "if-dev"`): huấn luyện trên đặc trưng tổng hợp ngẫu nhiên, không có nhãn. Chỉ còn dùng trong test, kết quả chấm không có ý nghĩa.

## Chạy trên máy

Python 3.12 (Docker và CI dùng 3.12; 3.13 cũng chạy được). Trong thư mục `ai/`:

```bash
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements-dev.txt   # Linux, macOS: .venv/bin/python
.venv/Scripts/python -m pytest
.venv/Scripts/ruff check . && .venv/Scripts/ruff format --check .
```

Trên Windows, đặt `PYTHONIOENCODING=utf-8` để in được tiếng Việt ra console. Chú thích trong `requirements*.txt` chỉ dùng ký tự ASCII, vì pip trên Windows đọc hai file này theo bảng mã của máy.

Sinh dữ liệu giả lập, tính đặc trưng rồi huấn luyện:

```bash
python data/generate.py --seed 42 --accounts 1000 --days 60 --out data/out
python features.py --data data/out --out data/out/features.csv
python train.py --features data/out/features.csv --data-seed 42 --out model
python evaluate.py --features data/out/features.csv --data-seed 42 --out data/out/evaluation.json
```

- `train.py` chọn ngưỡng trên 5 ngày cuối của phần huấn luyện, chỉ tính giao dịch bình thường mà luật không bắt (ai.md mục 6). In ra số cảnh báo sai thêm và số bất thường model bắt được trên 5 ngày đó.
- `evaluate.py` huấn luyện lại rồi đo 3 cấu hình A, B, C trên 15 ngày cuối, ở nhiều mức cảnh báo sai, kèm AUC theo loại. Kết quả và cách đọc ở [ai-danh-gia.md](../docs/phase2/ai-danh-gia.md).

**Dữ liệu giả lập** (ai.md mục 3), tham số mặc định:
- Khoảng 49.000 giao dịch, khoảng 3% `failed` do thiếu số dư, khoảng 2% bất thường có đủ 7 loại. Chạy mất vài giây.
- Cùng seed thì ra đúng cùng file, từng byte, kể cả khi `PYTHONHASHSEED` khác.
- Ba loại `ODD_HOUR_LARGE`, `MULE_FAN_IN`, `SUBTLE_COMBO` không trúng luật nào. `LARGE_SPIKE`, `NEW_PAYEE_LARGE`, `ACCOUNT_DRAIN` luôn trúng luật tương ứng. Giao dịch bình thường cũng có trường hợp trúng luật (chi lương hàng loạt, merchant chuyển khoản lớn), để đo được cảnh báo sai.
- `tests/test_generate.py` kiểm tra các điều trên, định dạng mục 3.1 và số dư tính tuần tự.

## Dịch vụ chấm điểm

```bash
docker build -t banking-scoring ./ai          # ở thư mục gốc repo, model huấn luyện lúc build
docker run --rm -p 127.0.0.1:8000:8000 banking-scoring
curl localhost:8000/health
```

- `POST /score` nhận đúng 12 đặc trưng, trả `score`, `threshold`, `isAnomaly`, `modelVersion` (ai.md mục 7).
- Trả `422` khi thiếu hoặc thừa trường, sai kiểu (chuỗi, boolean), hoặc giá trị không hợp lệ: đếm âm hay không nguyên, `is_new_payee` khác 0 và 1, sin, cos ngoài khoảng −1 đến 1.
- `score` luôn trong khoảng 0 đến 1.
- Không có trang `/docs`. Container chạy bằng user không phải root, có healthcheck.

**Số đo trên máy dev** (Windows, Docker Desktop, model `if-2026.12.1`), 1.000 lần gọi liên tiếp từ máy vào container với đặc trưng lấy từ dữ liệu giả lập:
- p50 14,3 ms, p95 20,1 ms, p99 23,9 ms. Còn xa timeout 300 ms của worker.
- RAM của container khoảng 98 MB. Image khoảng 570 MB, phần lớn là numpy, scipy, scikit-learn.

## Kiểm tra khớp Python và SQL (ai.md mục 4)

`tests/fixtures/` có `accounts.csv`, `transactions.csv` đúng định dạng ai.md mục 3.1, và `features_expected.csv` là đặc trưng mà **cả Python lẫn SQL phải ra**, sai số dưới 1e-6.

Kịch bản ở `tests/fixtures/build_fixture.py`, gồm các trường hợp biên:
- Mốc đầu của khung 5 phút, 24 giờ, 720 giờ được tính. Sớm hơn 1 µs thì không.
- Giao dịch cùng thời điểm không tính cho nhau.
- Giao dịch `failed` chỉ tính vào `tx_count_*`. Có ca riêng để thấy nếu lỡ tính `failed` vào `is_new_payee`, `recipient_fan_in_24h` hay `sender_fan_in_24h`.
- Giờ 23 và 0 theo giờ Việt Nam, kể cả `16:59:59.999999Z` sát mốc đổi ngày.
- Cặp T24, T25 lệch biên khung 5 phút dưới 1 ms: cắt `created_at` xuống mili giây thì T24 rơi đúng mốc đầu khung và bị đếm. Đây là ca bắt lỗi nếu hàm nạp lỡ đổi `created_at` qua `Date` của JS.
- Tài khoản chưa có lịch sử.

Sửa kịch bản thì chạy lại `python tests/fixtures/build_fixture.py`.

Đã đối chiếu tay: nạp fixture vào PostgreSQL trong một transaction rồi rollback, chạy đúng câu SQL của `FraudFeaturesService`. Kết quả: 21/21 giao dịch khớp, sai lệch lớn nhất 1,4e-14.

**Chạy tự động (bước 1b):** `backend/test/ai-feature-parity.e2e-spec.ts` nạp bộ fixture bằng `backend/test/support/load-ai-csv.ts` trong một transaction rồi rollback, gọi `FraudFeaturesService.compute` cho 23 giao dịch completed và so với `features_expected.csv`. Chạy trong `npm run test:e2e` của backend, nên CI tự kiểm tra mỗi khi sửa câu SQL, `features.py` hoặc fixture. Sửa fixture thì phải commit lại cả `features_expected.csv`.

Python đọc thẳng từ CSV, còn SQL đọc từ các bảng, nên hàm nạp giữ đúng:
- `accounts.created_at` bằng `opened_at`, cho `account_age_days`.
- `ledger_entries.balance_after` của dòng debit bằng `balance_after_from`, cho `drain_ratio`.
- `created_at` của giao dịch truyền dạng chuỗi vào SQL, không qua `Date` của JS, vì `Date` chỉ giữ mili giây.

e2e còn nạp thêm hai giao dịch `deposit` vào và ra khỏi tài khoản gửi của MAIN, ngay trước MAIN, rồi kiểm tra đặc trưng của MAIN không đổi. CSV không có cột `type` nên phía Python không kiểm tra được bộ lọc `type = 'transfer'` của câu SQL.

## Cho bước 5 và 6

**Worker (TV3):**
- Trong docker compose, `SCORING_URL` để trống thì worker mặc định gọi `http://scoring:8000`. Chạy worker trên máy bằng npm thì chạy container như trên rồi đặt `SCORING_URL=http://localhost:8000`.
- Body của `POST /score` có **đúng 12 trường**, tên theo `FRAUD_FEATURE_NAMES`, giá trị là số trong JSON. Ví dụ request, response ở [ai.md mục 7](../docs/phase2/ai.md).
  - Gửi thêm trường khác, ví dụ `transactionId` hay `completedCount30d`, thì nhận `422`.
  - Số gửi dạng chuỗi cũng bị `422`. Driver `pg` của Node trả `bigint` và `numeric` dạng chuỗi, mà `count(*)` là `bigint`. Câu SQL của `FraudFeaturesService` đúng nhờ các phép ép `::int`, bỏ một phép ép là mọi sự kiện đều `422`.
- Body của `422` có dạng `{"detail": [{"type", "loc", "msg", "input", ...}]}`. Ghi `detail` vào log mức `error` (ai.md mục 7), sự kiện vẫn `done`.

**Docker compose (TV5):**
- Service `scoring` build từ `./ai`. Healthcheck có sẵn trong image.
- **Không mở cổng ra ngoài**, kể cả `127.0.0.1`, vì chỉ worker gọi trong mạng nội bộ.
- Worker **không** khai báo `depends_on` với `condition: service_healthy` cho `scoring`. Nếu khai báo, tắt dịch vụ chấm điểm thì worker không khởi động được, trái với điều kiện "tắt dịch vụ thì worker vẫn gắn cờ bằng luật" ở ai.md mục 12.
