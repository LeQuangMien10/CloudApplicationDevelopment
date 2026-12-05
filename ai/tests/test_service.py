"""API của dịch vụ chấm điểm theo docs/phase2/ai.md mục 7."""

from __future__ import annotations

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from features import FEATURE_NAMES
from model import save_model
from service.app import ScoreRequest, app
from train import train_dev

# Ví dụ request ở ai.md mục 7
EXAMPLE = {
    "log_amount": 16.52,
    "amount_to_avg30": 12.4,
    "tx_count_5m": 0,
    "tx_count_1h": 1,
    "tx_count_24h": 3,
    "is_new_payee": 1,
    "hour_sin": -0.71,
    "hour_cos": 0.71,
    "drain_ratio": 0.35,
    "recipient_fan_in_24h": 2,
    "sender_fan_in_24h": 0,
    "account_age_days": 120.5,
}
NORMAL = {
    **EXAMPLE,
    "log_amount": 12.5,
    "amount_to_avg30": 1.0,
    "is_new_payee": 0,
    "drain_ratio": 0.2,
    "recipient_fan_in_24h": 1,
    "account_age_days": 700,
}
EXTREME = {
    **EXAMPLE,
    "amount_to_avg30": 80,
    "tx_count_5m": 12,
    "tx_count_1h": 20,
    "tx_count_24h": 40,
    "drain_ratio": 1.0,
    "recipient_fan_in_24h": 15,
    "sender_fan_in_24h": 15,
    "account_age_days": 1,
}


@pytest.fixture(scope="module")
def client(tmp_path_factory, monkeypatch_module) -> Iterator[TestClient]:
    directory = tmp_path_factory.mktemp("model")
    save_model(train_dev(rows=3000), directory)
    monkeypatch_module.setenv("MODEL_DIR", str(directory))
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="module")
def monkeypatch_module() -> Iterator[pytest.MonkeyPatch]:
    with pytest.MonkeyPatch.context() as mp:
        yield mp


def test_request_dung_ten_va_thu_tu_dac_trung():
    assert tuple(ScoreRequest.model_fields) == FEATURE_NAMES


def test_health(client):
    assert client.get("/health").json() == {"status": "ok", "modelVersion": "if-dev"}


def test_cham_diem_vi_du_trong_spec(client):
    response = client.post("/score", json=EXAMPLE)
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"score", "threshold", "isAnomaly", "modelVersion"}
    assert 0 <= body["score"] <= 1
    assert body["isAnomaly"] == (body["score"] >= body["threshold"])
    assert body["modelVersion"] == "if-dev"


def test_giao_dich_la_diem_cao_hon_giao_dich_thuong(client):
    normal = client.post("/score", json=NORMAL).json()
    extreme = client.post("/score", json=EXTREME).json()
    assert extreme["score"] > normal["score"]
    assert extreme["isAnomaly"] is True
    assert normal["isAnomaly"] is False


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        ({"log_amount": None}, "thiếu đặc trưng"),
        ({"account_id": "abc"}, "thừa trường, có thể là thông tin định danh"),
        ({"amount_to_avg30": "12.4"}, "số dạng chuỗi"),
        ({"is_new_payee": True}, "boolean"),
        ({"is_new_payee": 2}, "is_new_payee ngoài 0, 1"),
        ({"tx_count_5m": 1.5}, "đếm không nguyên"),
        ({"tx_count_5m": -1}, "đếm âm"),
        ({"hour_sin": 1.5}, "sin ngoài [-1, 1]"),
    ],
)
def test_request_sai_tra_422(client, change, reason):
    body = {**EXAMPLE, **change}
    body = {k: v for k, v in body.items() if v is not None}
    assert client.post("/score", json=body).status_code == 422, reason


def test_khong_mo_trang_tai_lieu(client):
    assert client.get("/docs").status_code == 404
