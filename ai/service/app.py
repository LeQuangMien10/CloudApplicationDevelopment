"""Dịch vụ chấm điểm rủi ro (docs/phase2/ai.md mục 7).

- POST /score nhận đúng 12 đặc trưng ở ai.md mục 4, trả score, threshold, isAnomaly,
  modelVersion. Thiếu, thừa đặc trưng hoặc sai kiểu thì 422, không đoán giá trị thay.
- GET /health cho healthcheck của container.
- Chỉ thấy các con số đặc trưng, không nhận và không trả thông tin định danh.
- Đọc model một lần lúc khởi động từ MODEL_DIR. Không đọc được thì dừng hẳn, không chạy khi
  không có model.

Chạy: uvicorn service.app:app --port 8000 (trong thư mục ai/)
"""

from __future__ import annotations

import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

import numpy as np
from fastapi import FastAPI, Request
from pydantic import BaseModel, ConfigDict, Field

from features import FEATURE_NAMES
from model import ScoringModel, load_model

DEFAULT_MODEL_DIR = Path(__file__).resolve().parent.parent / "model"

# Số thực JSON, nhận cả số nguyên. strict: chuỗi "1", true, false đều bị từ chối
NonNegative = Annotated[float, Field(ge=0)]
Count = Annotated[float, Field(ge=0, multiple_of=1)]
Unit = Annotated[float, Field(ge=-1, le=1)]
Binary = Annotated[float, Field(ge=0, le=1, multiple_of=1)]


class ScoreRequest(BaseModel):
    """Đúng tên và thứ tự FEATURE_NAMES. Test kiểm tra hai danh sách khớp nhau."""

    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)

    log_amount: NonNegative
    amount_to_avg30: NonNegative
    tx_count_5m: Count
    tx_count_1h: Count
    tx_count_24h: Count
    is_new_payee: Binary
    hour_sin: Unit
    hour_cos: Unit
    drain_ratio: NonNegative
    recipient_fan_in_24h: Count
    sender_fan_in_24h: Count
    account_age_days: NonNegative


class ScoreResponse(BaseModel):
    score: float
    threshold: float
    isAnomaly: bool
    modelVersion: str


class HealthResponse(BaseModel):
    status: str
    modelVersion: str


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    app.state.model = load_model(Path(os.environ.get("MODEL_DIR") or DEFAULT_MODEL_DIR))
    yield


app = FastAPI(title="Scoring service", lifespan=lifespan, docs_url=None, redoc_url=None)


def _model(request: Request) -> ScoringModel:
    return request.app.state.model


# Hàm thường, không async: FastAPI chạy trong thread pool nên tính toán không chặn event loop
@app.post("/score", response_model=ScoreResponse)
def score(body: ScoreRequest, request: Request) -> ScoreResponse:
    model = _model(request)
    x = np.array([[getattr(body, name) for name in FEATURE_NAMES]], dtype=float)
    value = float(model.score(x)[0])
    return ScoreResponse(
        score=value,
        threshold=model.threshold,
        isAnomaly=value >= model.threshold,
        modelVersion=model.version,
    )


@app.get("/health", response_model=HealthResponse)
def health(request: Request) -> HealthResponse:
    return HealthResponse(status="ok", modelVersion=_model(request).version)
