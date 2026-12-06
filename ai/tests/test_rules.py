"""Luật F6 bản Python. Cùng các trường hợp biên với backend/src/fraud/fraud-rules.spec.ts."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal

from features import FEATURE_NAMES, FeatureRow
from rules import RULE_SCORES, RuleConfig, evaluate_rules


def row(amount: str = "100000.00", count_30d: int = 0, **features: float) -> FeatureRow:
    base = dict.fromkeys(FEATURE_NAMES, 0.0)
    base.update({"amount_to_avg30": 1.0, "drain_ratio": 0.1})
    base.update(features)
    return FeatureRow(
        "t", datetime(2026, 11, 20, tzinfo=UTC), Decimal(amount), count_30d, base, 0, "", ""
    )


def test_giao_dich_binh_thuong_khong_trung():
    assert evaluate_rules(row()) == []


def test_large_amount_dung_nguong_va_can_k_giao_dich():
    assert evaluate_rules(row(count_30d=3, amount_to_avg30=10)) == ["LARGE_AMOUNT"]
    assert evaluate_rules(row(count_30d=2, amount_to_avg30=50)) == []
    assert evaluate_rules(row(count_30d=3, amount_to_avg30=9.999)) == []


def test_high_velocity_dung_nguong():
    assert evaluate_rules(row(tx_count_5m=5)) == ["HIGH_VELOCITY"]
    assert evaluate_rules(row(tx_count_5m=4)) == []


def test_new_payee_large_so_tien_chinh_xac_toi_xu():
    assert evaluate_rules(row("20000000.00", is_new_payee=1)) == ["NEW_PAYEE_LARGE"]
    assert evaluate_rules(row("19999999.99", is_new_payee=1)) == []
    assert evaluate_rules(row("20000000.00", is_new_payee=0)) == []


def test_drain_account_can_ty_le_va_so_tien_toi_thieu():
    assert evaluate_rules(row("1000000.00", drain_ratio=0.9)) == ["DRAIN_ACCOUNT"]
    assert evaluate_rules(row("999999.99", drain_ratio=1.0)) == []
    assert evaluate_rules(row("5000000.00", drain_ratio=0.8999)) == []


def test_trung_nhieu_luat_theo_thu_tu_diem():
    hit = row(
        "30000000.00",
        count_30d=3,
        amount_to_avg30=20,
        tx_count_5m=6,
        is_new_payee=1,
        drain_ratio=0.95,
    )
    assert evaluate_rules(hit) == list(RULE_SCORES)


def test_nguong_lay_tu_cau_hinh():
    config = RuleConfig(velocity_max_count=2)
    assert evaluate_rules(row(tx_count_5m=2), config) == ["HIGH_VELOCITY"]


def test_diem_khop_spec():
    assert RULE_SCORES == {
        "LARGE_AMOUNT": 60,
        "HIGH_VELOCITY": 50,
        "NEW_PAYEE_LARGE": 70,
        "DRAIN_ACCOUNT": 80,
    }
