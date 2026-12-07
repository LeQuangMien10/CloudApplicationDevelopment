"""Đặc trưng offline trên fixture cố định.

Giá trị của MAIN tính tay từ kịch bản ở tests/fixtures/build_fixture.py.
"""

from __future__ import annotations

import math
import uuid
from datetime import UTC, datetime
from decimal import Decimal
from pathlib import Path

import pytest

from features import (
    FEATURE_NAMES,
    FeatureRow,
    Transaction,
    compute_features,
    load_accounts,
    load_transactions,
    parse_utc,
    read_feature_csv,
)

FIXTURES = Path(__file__).resolve().parent / "fixtures"
NAMESPACE = uuid.UUID("6f1c2b8e-3d4a-4e5f-9a7b-1c2d3e4f5a6b")


def tx_id(code: str) -> str:
    return str(uuid.uuid5(NAMESPACE, f"transaction/{code}"))


@pytest.fixture(scope="module")
def rows() -> dict[str, FeatureRow]:
    computed = compute_features(
        load_accounts(FIXTURES / "accounts.csv"), load_transactions(FIXTURES / "transactions.csv")
    )
    return {row.transaction_id: row for row in computed}


def test_ten_va_thu_tu_dac_trung_khop_backend():
    # Cùng thứ tự với FRAUD_FEATURE_NAMES trong backend/src/fraud/fraud-features.service.ts
    backend = Path(__file__).resolve().parents[2] / "backend/src/fraud/fraud-features.service.ts"
    if not backend.exists():
        pytest.skip("Không có mã backend cạnh thư mục ai/")
    source = backend.read_text(encoding="utf-8")
    block = source.split("FRAUD_FEATURE_NAMES = [", 1)[1].split("]", 1)[0]
    names = tuple(part.strip().strip("'\"") for part in block.split(",") if part.strip())
    assert names == FEATURE_NAMES


def test_main_tinh_tay(rows):
    main = rows[tx_id("MAIN")]
    f = main.features
    # 30 ngày [t − 720 giờ, t): T02 (đúng mốc), T03, T13, T14, T15. T01 sớm hơn 1 µs không tính,
    # T16 failed không tính, T17 cùng thời điểm không tính
    assert main.completed_count_30d == 5
    assert f["amount_to_avg30"] == pytest.approx(9_500_000 / (850_000 / 5), abs=1e-9)
    assert f["log_amount"] == pytest.approx(math.log(9_500_001), abs=1e-12)
    # 5 phút: T15 (đúng mốc) và T16 failed. T14 sớm hơn 1 µs chỉ vào khung 1 giờ
    assert (f["tx_count_5m"], f["tx_count_1h"], f["tx_count_24h"]) == (2, 4, 4)
    assert f["is_new_payee"] == 1
    # 23 giờ 30 theo giờ Việt Nam, lấy giờ nguyên 23
    assert f["hour_sin"] == pytest.approx(math.sin(2 * math.pi * 23 / 24), abs=1e-12)
    assert f["hour_cos"] == pytest.approx(math.cos(2 * math.pi * 23 / 24), abs=1e-12)
    # Số dư trước: 10 triệu − 1,2 triệu chuyển đi + 1,5 triệu nhận vào = 10,3 triệu
    assert f["drain_ratio"] == pytest.approx(9_500_000 / 10_300_000, abs=1e-12)
    # Vào F trong 24 giờ: D (đúng mốc), C hai lần, B. E sớm hơn 1 µs không tính
    assert f["recipient_fan_in_24h"] == 3
    # Vào A trong 24 giờ: B hai lần. C lúc t − 25 giờ không tính
    assert f["sender_fan_in_24h"] == 1
    assert f["account_age_days"] == pytest.approx(50.6875, abs=1e-12)
    assert (main.label, main.anomaly_type, main.anomaly_group_id) == (1, "ACCOUNT_DRAIN", "G01")


def test_giao_dich_cung_thoi_diem_khong_tinh_cho_nhau(rows):
    same_time = rows[tx_id("T17")].features
    after = rows[tx_id("T18")].features
    # T17 không thấy MAIN. T18 sau 1 giây thấy T16, T17, MAIN; T15 đã ra khỏi khung 5 phút
    assert same_time["tx_count_5m"] == 2
    assert after["tx_count_5m"] == 3


def test_khong_co_lich_su(rows):
    f = rows[tx_id("T07")].features
    assert f["amount_to_avg30"] == 1.0
    assert (f["tx_count_5m"], f["tx_count_1h"], f["tx_count_24h"]) == (0, 0, 0)
    assert f["is_new_payee"] == 1
    assert rows[tx_id("T07")].completed_count_30d == 0


def test_nguoi_nhan_quen(rows):
    # C đã chuyển cho F ở T10 nên T11 không còn là người nhận mới
    assert rows[tx_id("T10")].features["is_new_payee"] == 1
    assert rows[tx_id("T11")].features["is_new_payee"] == 0


def test_0_gio_viet_nam(rows):
    f = rows[tx_id("T19")].features
    assert f["hour_sin"] == 0.0
    assert f["hour_cos"] == 1.0


def test_23_gio_viet_nam_sat_moc_doi_ngay(rows):
    # 16:59:59.999999Z vẫn là 23 giờ Việt Nam, 17:00:00Z (T19) mới là 0 giờ
    f = rows[tx_id("T23")].features
    assert f["hour_sin"] == pytest.approx(math.sin(2 * math.pi * 23 / 24))
    assert f["hour_cos"] == pytest.approx(math.cos(2 * math.pi * 23 / 24))


def test_lech_bien_duoi_1_mili_giay(rows):
    # T24 sớm hơn mốc đầu khung 5 phút của T25 đúng 0,4 ms. Giữ micro giây thì không đếm,
    # cắt xuống mili giây (Date của JS) thì T24 rơi đúng mốc và bị đếm
    f = rows[tx_id("T25")].features
    assert f["tx_count_5m"] == 0
    assert f["tx_count_1h"] == 1


def test_giao_dich_failed_khong_duoc_cham(rows):
    for code in ("T16", "T20", "T22"):
        assert tx_id(code) not in rows
    assert len(rows) == 23


def test_failed_khong_lam_nguoi_nhan_het_moi(rows):
    # T20 E→X failed rồi T21 E→X completed: X vẫn là người nhận mới. tx_count_24h vẫn đếm
    # T20, cùng T05 (E→F, 19 giờ trước). Không ai chuyển thành công vào X nên fan-in bằng 0
    f = rows[tx_id("T21")].features
    assert f["is_new_payee"] == 1
    assert f["tx_count_24h"] == 2
    assert f["recipient_fan_in_24h"] == 0


def test_failed_vao_nguoi_gui_khong_tinh_fan_in(rows):
    # T22 H→A failed lúc 2 giờ trước MAIN. Chỉ B chuyển thành công vào A trong 24 giờ
    assert rows[tx_id("MAIN")].features["sender_fan_in_24h"] == 1


def test_khop_file_ky_vong(rows):
    """features_expected.csv là thứ SQL phải ra. Sửa features.py mà file này đổi thì phải biết."""
    expected = {
        row.transaction_id: row for row in read_feature_csv(FIXTURES / "features_expected.csv")
    }
    assert expected.keys() == rows.keys()
    for transaction_id, want in expected.items():
        got = rows[transaction_id]
        assert got.completed_count_30d == want.completed_count_30d
        for name in FEATURE_NAMES:
            assert got.features[name] == pytest.approx(want.features[name], abs=1e-9), name


def test_thoi_diem_phai_co_duoi_z():
    assert parse_utc("2026-11-20T16:30:00.000001Z") == datetime(
        2026, 11, 20, 16, 30, 0, 1, tzinfo=UTC
    )
    with pytest.raises(ValueError):
        parse_utc("2026-11-20T23:30:00+07:00")


def test_thieu_tai_khoan_gui():
    tx = Transaction(
        "t",
        "khong-co",
        "b",
        Decimal("1"),
        parse_utc("2026-11-20T00:00:00Z"),
        "completed",
        Decimal("0"),
        0,
        "",
        "",
    )
    with pytest.raises(ValueError, match="khong-co"):
        compute_features({}, [tx])
