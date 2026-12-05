"""Tính đặc trưng offline từ CSV, theo docs/phase2/ai.md mục 4.

Phải ra cùng kết quả với câu SQL trong backend/src/fraud/fraud-features.service.ts (sai số dưới
1e-6), nên mọi quy ước dưới đây khớp với câu SQL đó:

- t là created_at của giao dịch đang chấm. Mọi khung thời gian là [t − khung, t): tính mốc
  t − khung, không tính t, nên không tính chính giao dịch này và các giao dịch cùng thời điểm.
- CSV chỉ có chuyển khoản (type = 'transfer'). tx_count_* đếm cả completed và failed, các đặc
  trưng khác chỉ tính completed.
- 30 ngày là đúng 720 giờ.
- Giờ lấy theo Asia/Ho_Chi_Minh.
- Số tiền giữ dạng Decimal tới lúc chia, như numeric của PostgreSQL.

Chỉ chấm giao dịch completed: giao dịch failed không có sự kiện TRANSFER_COMPLETED.

Chạy: python features.py --data data/out --out data/out/features.csv
"""

from __future__ import annotations

import argparse
import csv
import math
from bisect import bisect_left
from collections import defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from pathlib import Path
from zoneinfo import ZoneInfo

# Tên và thứ tự cố định, khớp FRAUD_FEATURE_NAMES của backend. Đổi thì phải tăng phiên bản model.
FEATURE_NAMES: tuple[str, ...] = (
    "log_amount",
    "amount_to_avg30",
    "tx_count_5m",
    "tx_count_1h",
    "tx_count_24h",
    "is_new_payee",
    "hour_sin",
    "hour_cos",
    "drain_ratio",
    "recipient_fan_in_24h",
    "sender_fan_in_24h",
    "account_age_days",
)

VN_TZ = ZoneInfo("Asia/Ho_Chi_Minh")
WINDOW_30D = timedelta(hours=720)
WINDOW_24H = timedelta(hours=24)
WINDOW_1H = timedelta(hours=1)
WINDOW_5M = timedelta(minutes=5)

STATUS_COMPLETED = "completed"
STATUS_FAILED = "failed"


@dataclass(frozen=True)
class Transaction:
    """Một dòng của transactions.csv (ai.md mục 3.1)."""

    transaction_id: str
    from_account_id: str
    to_account_id: str
    amount: Decimal
    created_at: datetime
    status: str
    balance_after_from: Decimal | None
    label: int
    anomaly_type: str
    anomaly_group_id: str


@dataclass(frozen=True)
class FeatureRow:
    """Đặc trưng của một giao dịch completed, kèm giá trị phụ cho luật và nhãn để đánh giá."""

    transaction_id: str
    created_at: datetime
    amount: Decimal
    # Giá trị phụ cho điều kiện K của LARGE_AMOUNT, không gửi cho model
    completed_count_30d: int
    features: dict[str, float]
    label: int
    anomaly_type: str
    anomaly_group_id: str


def parse_utc(value: str) -> datetime:
    """Đọc thời điểm ISO 8601 UTC có đuôi Z, giữ micro giây như timestamptz."""
    if not value.endswith("Z"):
        raise ValueError(f"Thời điểm phải theo UTC, có đuôi Z: {value!r}")
    return datetime.fromisoformat(value).astimezone(UTC)


def format_utc(value: datetime) -> str:
    """Ghi thời điểm theo ISO 8601 UTC đuôi Z, đủ micro giây."""
    return value.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def load_accounts(path: Path) -> dict[str, datetime]:
    """Đọc accounts.csv, trả account_id → opened_at."""
    with path.open(newline="", encoding="utf-8") as f:
        return {row["account_id"]: parse_utc(row["opened_at"]) for row in csv.DictReader(f)}


def load_transactions(path: Path) -> list[Transaction]:
    """Đọc transactions.csv. Kiểm tra trạng thái và số dư để lỗi dữ liệu lộ ra sớm."""
    result: list[Transaction] = []
    with path.open(newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            status = row["status"]
            if status not in (STATUS_COMPLETED, STATUS_FAILED):
                raise ValueError(f"Trạng thái lạ {status!r} ở giao dịch {row['transaction_id']}")
            balance = row["balance_after_from"]
            if status == STATUS_COMPLETED and not balance:
                raise ValueError(f"Giao dịch completed {row['transaction_id']} thiếu số dư")
            result.append(
                Transaction(
                    transaction_id=row["transaction_id"],
                    from_account_id=row["from_account_id"],
                    to_account_id=row["to_account_id"],
                    amount=Decimal(row["amount"]),
                    created_at=parse_utc(row["created_at"]),
                    status=status,
                    balance_after_from=Decimal(balance) if balance else None,
                    label=int(row.get("label") or 0),
                    anomaly_type=row.get("anomaly_type") or "",
                    anomaly_group_id=row.get("anomaly_group_id") or "",
                )
            )
    return result


class _TimeSeries:
    """Các mốc thời gian đã sắp xếp, đếm số mốc trong [lo, hi) bằng tìm kiếm nhị phân."""

    def __init__(self) -> None:
        self.times: list[datetime] = []

    def count(self, lo: datetime, hi: datetime) -> int:
        return bisect_left(self.times, hi) - bisect_left(self.times, lo)

    def any_before(self, t: datetime) -> bool:
        return bisect_left(self.times, t) > 0


class _AmountSeries(_TimeSeries):
    """Thêm tổng cộng dồn số tiền để tính trung bình trong một khung."""

    def __init__(self) -> None:
        super().__init__()
        self.prefix: list[Decimal] = [Decimal(0)]

    def add(self, t: datetime, amount: Decimal) -> None:
        self.times.append(t)
        self.prefix.append(self.prefix[-1] + amount)

    def count_and_sum(self, lo: datetime, hi: datetime) -> tuple[int, Decimal]:
        i, j = bisect_left(self.times, lo), bisect_left(self.times, hi)
        return j - i, self.prefix[j] - self.prefix[i]


class _SenderSeries(_TimeSeries):
    """Người gửi theo thời gian, cho COUNT(DISTINCT from_account_id) trong một khung."""

    def __init__(self) -> None:
        super().__init__()
        self.senders: list[str] = []

    def add(self, t: datetime, sender: str) -> None:
        self.times.append(t)
        self.senders.append(sender)

    def distinct(self, lo: datetime, hi: datetime) -> int:
        i, j = bisect_left(self.times, lo), bisect_left(self.times, hi)
        return len(set(self.senders[i:j]))


def compute_features(
    opened_at: dict[str, datetime], transactions: list[Transaction]
) -> list[FeatureRow]:
    """Tính đặc trưng cho mọi giao dịch completed, theo thứ tự thời gian."""
    ordered = sorted(transactions, key=lambda tx: tx.created_at)

    sender_all: defaultdict[str, _TimeSeries] = defaultdict(_TimeSeries)
    sender_completed: defaultdict[str, _AmountSeries] = defaultdict(_AmountSeries)
    pair_completed: defaultdict[tuple[str, str], _TimeSeries] = defaultdict(_TimeSeries)
    recipient_completed: defaultdict[str, _SenderSeries] = defaultdict(_SenderSeries)

    for tx in ordered:
        sender_all[tx.from_account_id].times.append(tx.created_at)
        if tx.status == STATUS_COMPLETED:
            sender_completed[tx.from_account_id].add(tx.created_at, tx.amount)
            pair_completed[(tx.from_account_id, tx.to_account_id)].times.append(tx.created_at)
            recipient_completed[tx.to_account_id].add(tx.created_at, tx.from_account_id)

    rows: list[FeatureRow] = []
    for tx in ordered:
        if tx.status != STATUS_COMPLETED:
            continue
        if tx.from_account_id not in opened_at:
            raise ValueError(f"Không có tài khoản gửi {tx.from_account_id} trong accounts.csv")
        rows.append(
            _features_of(
                tx, opened_at, sender_all, sender_completed, pair_completed, recipient_completed
            )
        )
    return rows


def _features_of(
    tx: Transaction,
    opened_at: dict[str, datetime],
    sender_all: defaultdict[str, _TimeSeries],
    sender_completed: defaultdict[str, _AmountSeries],
    pair_completed: defaultdict[tuple[str, str], _TimeSeries],
    recipient_completed: defaultdict[str, _SenderSeries],
) -> FeatureRow:
    t = tx.created_at
    sender, recipient = tx.from_account_id, tx.to_account_id
    assert tx.balance_after_from is not None  # đã kiểm tra lúc đọc

    count_30d, sum_30d = sender_completed[sender].count_and_sum(t - WINDOW_30D, t)
    velocity = sender_all[sender]
    hour = t.astimezone(VN_TZ).hour

    features = {
        "log_amount": math.log(float(1 + tx.amount)),
        # Chưa có giao dịch nào trong 30 ngày thì bằng 1 (ai.md mục 4)
        "amount_to_avg30": 1.0 if count_30d == 0 else float(tx.amount / (sum_30d / count_30d)),
        "tx_count_5m": velocity.count(t - WINDOW_5M, t),
        "tx_count_1h": velocity.count(t - WINDOW_1H, t),
        "tx_count_24h": velocity.count(t - WINDOW_24H, t),
        "is_new_payee": 0 if pair_completed[(sender, recipient)].any_before(t) else 1,
        "hour_sin": math.sin(2 * math.pi * hour / 24),
        "hour_cos": math.cos(2 * math.pi * hour / 24),
        # Số dư trước giao dịch dựng lại từ số dư sau, như dòng sổ cái debit
        "drain_ratio": float(tx.amount / (tx.balance_after_from + tx.amount)),
        "recipient_fan_in_24h": recipient_completed[recipient].distinct(t - WINDOW_24H, t),
        "sender_fan_in_24h": recipient_completed[sender].distinct(t - WINDOW_24H, t),
        "account_age_days": (t - opened_at[sender]).total_seconds() / 86400,
    }
    return FeatureRow(
        transaction_id=tx.transaction_id,
        created_at=t,
        amount=tx.amount,
        completed_count_30d=count_30d,
        features=features,
        label=tx.label,
        anomaly_type=tx.anomaly_type,
        anomaly_group_id=tx.anomaly_group_id,
    )


FEATURE_CSV_COLUMNS: tuple[str, ...] = (
    "transaction_id",
    "created_at",
    "amount",
    "completed_count_30d",
    *FEATURE_NAMES,
    "label",
    "anomaly_type",
    "anomaly_group_id",
)


def write_feature_csv(rows: list[FeatureRow], path: Path) -> None:
    """Ghi đặc trưng ra CSV. Số thực ghi bằng repr để đọc lại ra đúng giá trị."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f, lineterminator="\n")
        writer.writerow(FEATURE_CSV_COLUMNS)
        for row in rows:
            writer.writerow(
                [
                    row.transaction_id,
                    format_utc(row.created_at),
                    f"{row.amount:.2f}",
                    row.completed_count_30d,
                    *(repr(row.features[name]) for name in FEATURE_NAMES),
                    row.label,
                    row.anomaly_type,
                    row.anomaly_group_id,
                ]
            )


def read_feature_csv(path: Path) -> list[FeatureRow]:
    """Đọc file do write_feature_csv ghi."""
    with path.open(newline="", encoding="utf-8") as f:
        return [
            FeatureRow(
                transaction_id=row["transaction_id"],
                created_at=parse_utc(row["created_at"]),
                amount=Decimal(row["amount"]),
                completed_count_30d=int(row["completed_count_30d"]),
                features={name: float(row[name]) for name in FEATURE_NAMES},
                label=int(row["label"]),
                anomaly_type=row["anomaly_type"],
                anomaly_group_id=row["anomaly_group_id"],
            )
            for row in csv.DictReader(f)
        ]


def main() -> None:
    parser = argparse.ArgumentParser(description="Tính đặc trưng offline từ CSV (ai.md mục 4)")
    parser.add_argument(
        "--data",
        type=Path,
        default=Path("data/out"),
        help="Thư mục có accounts.csv và transactions.csv",
    )
    parser.add_argument("--out", type=Path, default=Path("data/out/features.csv"))
    args = parser.parse_args()

    opened_at = load_accounts(args.data / "accounts.csv")
    rows = compute_features(opened_at, load_transactions(args.data / "transactions.csv"))
    write_feature_csv(rows, args.out)
    print(f"Đã ghi {len(rows)} dòng đặc trưng vào {args.out}")


if __name__ == "__main__":
    main()
