"""Dựng bộ dữ liệu nhỏ cố định cho kiểm tra khớp Python và SQL (docs/phase2/ai.md mục 4).

Ghi accounts.csv, transactions.csv đúng định dạng ai.md mục 3.1, rồi features_expected.csv do
features.py tính. Script nạp CSV vào DB (bước 1b) nạp cùng bộ này, câu SQL của F6 phải ra đúng
features_expected.csv với sai số dưới 1e-6.

Các giá trị chính của giao dịch MAIN đã tính tay ở tests/test_features.py.

Chạy lại sau khi sửa kịch bản: python tests/fixtures/build_fixture.py (trong thư mục ai/)
"""

from __future__ import annotations

import csv
import sys
import uuid
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent))

from features import (  # noqa: E402
    compute_features,
    format_utc,
    load_accounts,
    load_transactions,
    write_feature_csv,
)

# 23 giờ 30 theo giờ Việt Nam
TM = datetime(2026, 11, 20, 16, 30, tzinfo=UTC)
US = timedelta(microseconds=1)
# Cặp P→Q cách xa MAIN, lệch biên dưới 1 ms: cắt created_at xuống mili giây thì kết quả đổi
TP = datetime(2026, 11, 17, 3, tzinfo=UTC)
NAMESPACE = uuid.UUID("6f1c2b8e-3d4a-4e5f-9a7b-1c2d3e4f5a6b")

# Mã ngắn, hồ sơ, thời điểm mở, số dư ban đầu
ACCOUNTS = [
    ("A", "salaried", datetime(2026, 10, 1, tzinfo=UTC), "10000000.00"),
    ("B", "salaried", datetime(2026, 9, 1, tzinfo=UTC), "100000000.00"),
    ("C", "merchant", datetime(2026, 9, 1, tzinfo=UTC), "100000000.00"),
    ("D", "student", datetime(2026, 9, 1, tzinfo=UTC), "5000000.00"),
    ("E", "student", datetime(2026, 9, 1, tzinfo=UTC), "5000000.00"),
    ("F", "mule", datetime(2026, 9, 1, tzinfo=UTC), "1000000.00"),
    ("M", "student", datetime(2026, 11, 1, tzinfo=UTC), "2000000.00"),
    ("X", "merchant", datetime(2026, 9, 1, tzinfo=UTC), "0.00"),
    ("H", "student", datetime(2026, 9, 1, tzinfo=UTC), "100000.00"),
    ("P", "student", datetime(2026, 9, 1, tzinfo=UTC), "1000000.00"),
    ("Q", "merchant", datetime(2026, 9, 1, tzinfo=UTC), "0.00"),
]

# Mã ngắn, gửi, nhận, số tiền, thời điểm, nhãn bất thường. Trạng thái do số dư quyết định.
EVENTS = [
    ("T01", "A", "B", "300000.00", TM - timedelta(hours=720) - US, None),  # ngoài 30 ngày 1 µs
    ("T02", "A", "B", "200000.00", TM - timedelta(hours=720), None),  # đúng mốc đầu 30 ngày
    ("T03", "A", "C", "400000.00", TM - timedelta(hours=48), None),
    ("T04", "C", "A", "500000.00", TM - timedelta(hours=25), None),  # ngoài 24 giờ vào A
    ("T05", "E", "F", "100000.00", TM - timedelta(hours=24) - US, None),  # ngoài 24 giờ vào F
    ("T06", "D", "F", "100000.00", TM - timedelta(hours=24), None),  # đúng mốc đầu 24 giờ
    ("T07", "M", "B", "30000.00", TM - timedelta(hours=24), None),  # M chưa có lịch sử
    ("T08", "B", "A", "500000.00", TM - timedelta(hours=11), None),
    ("T09", "B", "A", "500000.00", TM - timedelta(hours=10), None),
    ("T10", "C", "F", "100000.00", TM - timedelta(hours=3), None),
    ("T11", "C", "F", "100000.00", TM - timedelta(hours=2), None),  # C lần hai, đếm một
    ("T12", "B", "F", "100000.00", TM - timedelta(hours=1), None),
    ("T13", "A", "C", "50000.00", TM - timedelta(minutes=30), None),
    ("T14", "A", "D", "100000.00", TM - timedelta(minutes=5) - US, None),  # ngoài 5 phút 1 µs
    ("T15", "A", "D", "100000.00", TM - timedelta(minutes=5), None),  # đúng mốc đầu 5 phút
    ("T16", "A", "B", "50000000.00", TM - timedelta(minutes=3), None),  # không đủ số dư: failed
    ("T17", "A", "E", "50000.00", TM, None),  # cùng thời điểm với MAIN, không tính cho nhau
    ("MAIN", "A", "F", "9500000.00", TM, ("ACCOUNT_DRAIN", "G01")),
    ("T18", "A", "B", "10000.00", TM + timedelta(seconds=1), None),  # sau MAIN
    ("T19", "B", "C", "20000.00", datetime(2026, 11, 20, 17, tzinfo=UTC), None),  # 0 giờ VN
    # Giao dịch failed không làm người nhận hết "mới", không tính vào fan-in của người nhận
    ("T20", "E", "X", "20000000.00", TM - timedelta(hours=6), None),  # không đủ số dư: failed
    ("T21", "E", "X", "100000.00", TM - timedelta(hours=5), None),  # X vẫn là người nhận mới
    # Giao dịch failed vào A không tính vào sender_fan_in_24h của các giao dịch A gửi sau đó
    ("T22", "H", "A", "5000000.00", TM - timedelta(hours=2), None),  # không đủ số dư: failed
    ("T23", "C", "D", "10000.00", datetime(2026, 11, 20, 16, 59, 59, 999999, tzinfo=UTC), None),
    # T25 lúc TP + 0,9 ms, T24 lúc TP − 5 phút + 0,5 ms: T24 nằm ngoài khung 5 phút của T25.
    # Cắt cả hai xuống mili giây thì T24 rơi đúng mốc đầu khung và bị đếm nhầm
    ("T24", "P", "Q", "10000.00", TP - timedelta(minutes=5) + 500 * US, None),
    ("T25", "P", "Q", "10000.00", TP + 900 * US, None),
]


def account_id(code: str) -> str:
    return str(uuid.uuid5(NAMESPACE, f"account/{code}"))


def transaction_id(code: str) -> str:
    return str(uuid.uuid5(NAMESPACE, f"transaction/{code}"))


def build(out: Path) -> None:
    balances = {code: Decimal(opening) for code, _, _, opening in ACCOUNTS}

    with (out / "accounts.csv").open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(["account_id", "account_number", "profile", "opened_at", "opening_balance"])
        for i, (code, profile, opened, opening) in enumerate(ACCOUNTS, start=1):
            writer.writerow([account_id(code), f"9{i:011d}", profile, format_utc(opened), opening])

    # Số dư tính tuần tự theo thời gian, cùng thời điểm thì theo thứ tự trong EVENTS
    ordered = sorted(enumerate(EVENTS), key=lambda item: (item[1][4], item[0]))
    with (out / "transactions.csv").open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(
            [
                "transaction_id",
                "from_account_id",
                "to_account_id",
                "amount",
                "created_at",
                "status",
                "failure_reason",
                "balance_after_from",
                "balance_after_to",
                "label",
                "anomaly_type",
                "anomaly_group_id",
            ]
        )
        for _, (code, sender, recipient, amount, at, anomaly) in ordered:
            value = Decimal(amount)
            if balances[sender] < value:
                status, reason, after_from, after_to = "failed", "INSUFFICIENT_FUNDS", "", ""
            else:
                balances[sender] -= value
                balances[recipient] += value
                status, reason = "completed", ""
                after_from, after_to = f"{balances[sender]:.2f}", f"{balances[recipient]:.2f}"
            anomaly_type, group = anomaly or ("", "")
            writer.writerow(
                [
                    transaction_id(code),
                    account_id(sender),
                    account_id(recipient),
                    amount,
                    format_utc(at),
                    status,
                    reason,
                    after_from,
                    after_to,
                    1 if anomaly else 0,
                    anomaly_type,
                    group,
                ]
            )

    rows = compute_features(
        load_accounts(out / "accounts.csv"), load_transactions(out / "transactions.csv")
    )
    write_feature_csv(rows, out / "features_expected.csv")


if __name__ == "__main__":
    build(HERE)
    print(f"Đã ghi fixture vào {HERE}")
