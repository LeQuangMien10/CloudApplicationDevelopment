"""Huấn luyện, chọn ngưỡng, lưu và đọc model."""

from __future__ import annotations

import dataclasses
import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import numpy as np
import pytest

from features import FEATURE_NAMES, FeatureRow
from model import METADATA_FILE, load_model, save_model
from rules import evaluate_rules
from train import (
    MAX_FALSE_POSITIVE_RATE,
    choose_threshold,
    split_by_time,
    synthetic_features,
    threshold_rows,
    to_matrix,
    train_dev,
    train_from_features,
)

START = datetime(2026, 9, 1, tzinfo=UTC)


def labeled_rows(n_normal: int = 6000, n_anomaly: int = 60, seed: int = 7) -> list[FeatureRow]:
    """Đặc trưng tổng hợp rải đều trên 60 ngày, bất thường là các dòng lệch mạnh nhiều chỉ số."""
    rng = np.random.default_rng(seed)
    normal = synthetic_features(n_normal, seed)
    anomaly = synthetic_features(n_anomaly, seed + 1)
    columns = {name: i for i, name in enumerate(FEATURE_NAMES)}
    anomaly[:, columns["amount_to_avg30"]] *= 40
    anomaly[:, columns["tx_count_5m"]] += 10
    anomaly[:, columns["drain_ratio"]] = 0.98
    anomaly[:, columns["sender_fan_in_24h"]] += 12

    rows = []
    for values, label in [(normal, 0), (anomaly, 1)]:
        for x in values:
            at = START + timedelta(seconds=float(rng.uniform(0, 60 * 86400)))
            features = dict(zip(FEATURE_NAMES, map(float, x), strict=True))
            rows.append(
                FeatureRow(
                    f"t{len(rows)}",
                    at,
                    Decimal("1.00"),
                    0,
                    features,
                    label,
                    "X" if label else "",
                    "",
                )
            )
    return rows


def test_chia_theo_thoi_gian():
    rows = labeled_rows(600, 6)
    split = split_by_time(rows)
    train_end = min(r.created_at for r in rows) + timedelta(days=45)
    assert all(r.created_at < train_end for r in split.train)
    assert all(r.created_at >= train_end for r in split.evaluation)
    assert all(r.created_at >= train_end - timedelta(days=5) for r in split.selection)
    assert len(split.train) + len(split.evaluation) == len(rows)


def test_chon_nguong_khong_qua_5_tren_1000():
    scores = np.random.default_rng(1).random(10_000)
    threshold = choose_threshold(scores)
    assert (scores >= threshold).sum() <= 50
    # Ngưỡng nhỏ nhất có thể: hạ thêm một chút là vượt 50
    assert (scores >= np.sort(scores)[::-1][50]).sum() > 50


def test_canh_bao_khi_qua_it_dong_chon_nguong():
    with pytest.warns(UserWarning, match="dòng bình thường để chọn ngưỡng"):
        choose_threshold(np.random.default_rng(2).random(199))


def test_chon_nguong_khi_diem_trung_nhau():
    scores = np.array([0.9] * 10 + [0.1] * 990)
    threshold = choose_threshold(scores)
    assert (scores >= threshold).sum() <= 5


def test_huan_luyen_tren_du_lieu_co_nhan():
    model, split = train_from_features(labeled_rows(), data_seed=7, model_version="if-test.1")
    normal = threshold_rows(split.selection)
    flagged = model.score(to_matrix(normal)) >= model.threshold
    assert flagged.sum() <= MAX_FALSE_POSITIVE_RATE * len(normal)
    assert model.metadata["thresholdBasis"] == "normal-without-rule-hit"

    anomalies = [r for r in split.evaluation if r.label == 1]
    caught = model.score(to_matrix(anomalies)) >= model.threshold
    assert caught.mean() > 0.8
    assert model.metadata["trainRows"] == len(split.train)
    assert model.metadata["features"] == list(FEATURE_NAMES)


def test_giao_dich_luat_da_bat_khong_tinh_vao_nguong():
    # Thêm vào 5 ngày chọn ngưỡng nhiều giao dịch bình thường trúng HIGH_VELOCITY, rất lạ với
    # model. Chúng không được đẩy ngưỡng lên: ngưỡng phải giữ nguyên như khi không có chúng
    rows = labeled_rows()
    base, split = train_from_features(rows, data_seed=7, model_version="if-test.1")
    burst = []
    for i, row in enumerate(split.selection[:100]):
        features = dict(row.features, tx_count_5m=30.0, tx_count_1h=30.0, tx_count_24h=30.0)
        burst.append(dataclasses.replace(row, transaction_id=f"burst{i}", features=features))
    with_burst, _ = train_from_features(rows + burst, data_seed=7, model_version="if-test.1")
    assert all(evaluate_rules(row) == ["HIGH_VELOCITY"] for row in burst)
    assert len(threshold_rows(burst)) == 0
    # Rừng huấn luyện lại trên dữ liệu có thêm dòng nên điểm đổi chút ít, ngưỡng gần như giữ nguyên
    assert with_burst.threshold == pytest.approx(base.threshold, abs=0.05)
    # Nếu tính cả các dòng này, ngưỡng nhảy lên gần điểm của chúng
    all_normal = [r for r in split.selection + burst if r.label == 0]
    naive = choose_threshold(with_burst.score(to_matrix(all_normal)))
    assert naive > with_burst.threshold + 0.05


def test_model_tam_chay_lai_ra_cung_ket_qua():
    x = synthetic_features(50, 99)
    first, second = train_dev(rows=3000), train_dev(rows=3000)
    assert first.threshold == second.threshold
    np.testing.assert_array_equal(first.score(x), second.score(x))
    assert ((first.score(x) >= 0) & (first.score(x) <= 1)).all()


def test_luu_va_doc_lai(tmp_path):
    model = train_dev(rows=3000)
    save_model(model, tmp_path)
    loaded = load_model(tmp_path)
    x = synthetic_features(20, 5)
    np.testing.assert_array_equal(loaded.score(x), model.score(x))
    assert loaded.threshold == model.threshold
    assert loaded.version == "if-dev"


def test_doc_model_lech_dac_trung_thi_bao_loi(tmp_path):
    save_model(train_dev(rows=3000), tmp_path)
    path = tmp_path / METADATA_FILE
    metadata = json.loads(path.read_text(encoding="utf-8"))
    metadata["features"] = metadata["features"][::-1]
    path.write_text(json.dumps(metadata), encoding="utf-8")
    with pytest.raises(ValueError, match="đặc trưng"):
        load_model(tmp_path)
