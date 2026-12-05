# AI: luật kết hợp Isolation Forest

Spec ở [docs/phase2/ai.md](../docs/phase2/ai.md). Thư mục này có phần chạy offline (đặc trưng, huấn luyện, đánh giá) và dịch vụ chấm điểm.

## Tình trạng theo ai.md mục 12

| # | Việc | Tình trạng |
|---|---|---|
| 1, 1b | Sinh dữ liệu giả lập, script nạp CSV vào DB | Chưa có (TV3) |
| 2 | Đặc trưng offline, kiểm tra khớp với SQL | Xong `features.py` và fixture. Đã đối chiếu tay với câu SQL của F6, xem bên dưới. Còn đưa vào test tự động sau khi có bước 1b |
| 3 | Huấn luyện, chọn ngưỡng | Code xong (`train.py --features`). Chờ dữ liệu bước 1 để chạy |
| 4 | Dịch vụ chấm điểm, Dockerfile, job CI | Xong, đang chạy với **model tạm** |
| 7, 8 | Đánh giá, ADR 008 | Chờ bước 3. `rules.py` cho cấu hình A đã có |

**Model tạm** (`modelVersion = "if-dev"`): huấn luyện trên đặc trưng tổng hợp ngẫu nhiên, không có nhãn, ngưỡng đặt để 0,5% dòng huấn luyện bị gắn cờ. Chỉ để dựng và kiểm thử dịch vụ, worker và docker compose. Kết quả chấm của model này không có ý nghĩa. Khi có `data/generate.py`, Dockerfile đổi sang huấn luyện trên dữ liệu giả lập.

## Chạy trên máy

Python 3.12 (Docker và CI dùng 3.12; 3.13 cũng chạy được). Trong thư mục `ai/`:

```bash
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements-dev.txt   # Linux, macOS: .venv/bin/python
.venv/Scripts/python -m pytest
.venv/Scripts/ruff check . && .venv/Scripts/ruff format --check .
```

Trên Windows, đặt `PYTHONIOENCODING=utf-8` để in được tiếng Việt ra console.

Khi có dữ liệu giả lập:

```bash
python features.py --data data/out --out data/out/features.csv
python train.py --features data/out/features.csv --data-seed 42 --out model
```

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

**Số đo trên máy dev** (Windows, Docker Desktop, model tạm), 1.000 lần gọi liên tiếp từ máy vào container:
- p50 10 ms, p95 13,6 ms. Còn xa timeout 300 ms của worker.
- RAM của container khoảng 100 MB. Image khoảng 570 MB, phần lớn là numpy, scipy, scikit-learn.

## Kiểm tra khớp Python và SQL (ai.md mục 4)

`tests/fixtures/` có `accounts.csv`, `transactions.csv` đúng định dạng ai.md mục 3.1, và `features_expected.csv` là đặc trưng mà **cả Python lẫn SQL phải ra**, sai số dưới 1e-6.

Kịch bản ở `tests/fixtures/build_fixture.py`, gồm các trường hợp biên:
- Mốc đầu của khung 5 phút, 24 giờ, 720 giờ được tính. Sớm hơn 1 µs thì không.
- Giao dịch cùng thời điểm không tính cho nhau.
- Giao dịch `failed` chỉ tính vào `tx_count_*`.
- Giờ 23 và 0 theo giờ Việt Nam.
- Tài khoản chưa có lịch sử.

Sửa kịch bản thì chạy lại `python tests/fixtures/build_fixture.py`.

Đã đối chiếu tay: nạp fixture vào PostgreSQL trong một transaction rồi rollback, chạy đúng câu SQL của `FraudFeaturesService`. Kết quả: 19/19 giao dịch khớp, sai lệch lớn nhất 1,4e-14.

**Cho bước 1b (TV3):** script nạp CSV nạp được bộ `tests/fixtures/` thì thêm một e2e ở backend: nạp fixture, gọi `FraudFeaturesService.compute` cho từng giao dịch completed, so với `features_expected.csv`. Khi đó kiểm tra khớp chạy tự động trong CI.

## Cho bước 5 và 6

- **Worker (TV3):** trong docker compose đặt `SCORING_URL=http://scoring:8000`, gọi `POST /score` với đúng thứ tự và tên trong `FRAUD_FEATURE_NAMES`. Trước khi có compose, chạy container như trên rồi đặt `SCORING_URL=http://localhost:8000`.
- **Docker compose (TV5):** service `scoring` build từ `./ai`. **Không mở cổng ra ngoài**, kể cả `127.0.0.1`, vì chỉ worker gọi trong mạng nội bộ. Healthcheck có sẵn trong image.
