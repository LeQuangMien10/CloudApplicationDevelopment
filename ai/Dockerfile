# Dịch vụ chấm điểm rủi ro (docs/phase2/ai.md mục 7). Chỉ nghe trong mạng nội bộ của docker.
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    MODEL_DIR=/app/model
WORKDIR /app
COPY requirements.txt ./
RUN pip install -r requirements.txt
COPY features.py model.py rules.py train.py ./
COPY data/generate.py ./data/
COPY service ./service
# Model huấn luyện lúc build, không commit vào repo (ai.md mục 6): sinh dữ liệu giả lập với seed
# cố định, tính đặc trưng, huấn luyện. Cùng seed và cùng phiên bản thư viện thì ra đúng model đó.
# Dữ liệu chỉ dùng trong bước này, xóa ngay để image không mang theo gần 20 MB CSV.
ARG DATA_SEED=42
ARG MODEL_VERSION=if-2026.12.1
RUN python data/generate.py --seed "$DATA_SEED" --out /tmp/data \
 && python features.py --data /tmp/data --out /tmp/data/features.csv \
 && python train.py --features /tmp/data/features.csv --data-seed "$DATA_SEED" \
      --model-version "$MODEL_VERSION" --out "$MODEL_DIR" \
 && rm -rf /tmp/data
RUN useradd --system --uid 10001 scoring
USER scoring
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=5 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=2)"
# Một worker là đủ: mỗi lần chấm vài mili giây, chạy trong thread pool của FastAPI
CMD ["uvicorn", "service.app:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
