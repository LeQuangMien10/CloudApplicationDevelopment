"""Chỉ số đánh giá (ai.md mục 8), tính tay trên vài dòng."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal

import numpy as np
import pytest

from evaluate import compute_metrics, extra_false_positives_per_1000
from features import FEATURE_NAMES, FeatureRow

AT = datetime(2026, 11, 1, tzinfo=UTC)


def row(tx: str, label: int = 0, anomaly_type: str = "", group: str = "") -> FeatureRow:
    return FeatureRow(
        tx,
        AT,
        Decimal("1.00"),
        0,
        dict.fromkeys(FEATURE_NAMES, 0.0),
        label,
        anomaly_type,
        group,
    )


ROWS = [
    # Mẫu VELOCITY_BURST G1 có 3 giao dịch, chỉ giao dịch cuối bị gắn cờ: theo mẫu vẫn bắt được
    row("v1", 1, "VELOCITY_BURST", "G1"),
    row("v2", 1, "VELOCITY_BURST", "G1"),
    row("v3", 1, "VELOCITY_BURST", "G1"),
    # Hai mẫu MULE_FAN_IN, G2 bị bỏ sót hoàn toàn
    row("m1", 1, "MULE_FAN_IN", "G2"),
    row("m2", 1, "MULE_FAN_IN", "G3"),
    *(row(f"n{i}") for i in range(5)),
]
FLAGGED = np.array([0, 0, 1, 0, 1, 1, 0, 0, 0, 0], dtype=bool)


def test_chi_so_theo_giao_dich_va_theo_mau():
    m = compute_metrics(ROWS, FLAGGED)
    assert (m.flagged, m.true_positives, m.false_positives) == (3, 2, 1)
    assert m.precision == pytest.approx(2 / 3)
    assert m.recall == pytest.approx(2 / 5)
    assert m.f1 == pytest.approx(2 * (2 / 3) * (2 / 5) / (2 / 3 + 2 / 5))
    assert m.false_positives_per_1000 == pytest.approx(1000 / 5)
    # 3 mẫu, bắt được G1 và G3
    assert m.group_recall == pytest.approx(2 / 3)
    assert m.recall_by_type == {"MULE_FAN_IN": 0.5, "VELOCITY_BURST": pytest.approx(1 / 3)}
    assert m.group_recall_by_type == {"MULE_FAN_IN": 0.5, "VELOCITY_BURST": 1.0}


def test_khong_gan_co_nao_thi_khong_chia_cho_0():
    m = compute_metrics(ROWS, np.zeros(len(ROWS), dtype=bool))
    assert (m.precision, m.recall, m.f1, m.group_recall) == (0.0, 0.0, 0.0, 0.0)


def test_canh_bao_sai_them_chi_tinh_dong_binh_thuong_luat_khong_bat():
    # n0 luật đã bắt, model gắn thêm cờ: không tính. n1 chỉ model gắn cờ: tính.
    # v1 là bất thường: không phải cảnh báo sai
    rules = np.array([0, 0, 0, 0, 0, 1, 0, 0, 0, 0], dtype=bool)
    by_model = np.array([1, 0, 0, 0, 0, 1, 1, 0, 0, 0], dtype=bool)
    assert extra_false_positives_per_1000(ROWS, rules, by_model) == pytest.approx(1000 / 5)
