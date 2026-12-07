"""Huấn luyện Isolation Forest và chọn ngưỡng (docs/phase2/ai.md mục 3.4, 6).

Hai cách chạy:

1. Dữ liệu giả lập có nhãn (bước 3 ở ai.md mục 12):
     python features.py --data data/out --out data/out/features.csv
     python train.py --features data/out/features.csv --data-seed 42 --out model
   - Chia theo thời gian: 45 ngày đầu để huấn luyện, phần còn lại để đánh giá.
   - Huấn luyện không dùng label. Ngưỡng chọn trên 5 ngày cuối của tập huấn luyện, sao cho
     model gắn cờ thêm không quá 5 trên 1.000 giao dịch bình thường **mà luật không bắt**
     (ai.md mục 6). Giao dịch luật đã bắt thì đằng nào Operator cũng xem, model gắn thêm cờ
     không tốn thêm lượt xem nào, nên không tính vào ngưỡng.

2. Model tạm khi chưa có dữ liệu giả lập (--dev):
     python train.py --dev --out model
   Đặc trưng tổng hợp ngẫu nhiên theo phân bố gần đúng, không có nhãn. Ngưỡng đặt để 0,5% dòng
   huấn luyện bị gắn cờ. Chỉ để dựng và kiểm thử dịch vụ chấm điểm, không dùng để đánh giá.
"""

from __future__ import annotations

import argparse
import math
import warnings
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np

from features import FEATURE_NAMES, FeatureRow, read_feature_csv
from model import FOREST_PARAMS, ScoringModel, fit_forest, save_model
from rules import evaluate_rules

TRAIN_DAYS = 45
THRESHOLD_SELECTION_DAYS = 5
MAX_FALSE_POSITIVE_RATE = 0.005
DEV_MODEL_VERSION = "if-dev"
DEV_ROWS = 20_000
# Ghi vào metadata: ngưỡng tính trên giao dịch bình thường không trúng luật nào
THRESHOLD_BASIS = "normal-without-rule-hit"


@dataclass
class TimeSplit:
    train: list[FeatureRow]
    selection: list[FeatureRow]
    evaluation: list[FeatureRow]


def split_by_time(
    rows: list[FeatureRow],
    train_days: int = TRAIN_DAYS,
    selection_days: int = THRESHOLD_SELECTION_DAYS,
) -> TimeSplit:
    """Chia theo created_at để không rò rỉ thông tin từ tương lai (ai.md mục 3.4)."""
    if not rows:
        raise ValueError("Không có dòng đặc trưng nào")
    start = min(row.created_at for row in rows)
    train_end = start + timedelta(days=train_days)
    selection_start = train_end - timedelta(days=selection_days)
    train = [row for row in rows if row.created_at < train_end]
    return TimeSplit(
        train=train,
        selection=[row for row in train if row.created_at >= selection_start],
        evaluation=[row for row in rows if row.created_at >= train_end],
    )


def to_matrix(rows: list[FeatureRow]) -> np.ndarray:
    return np.array([[row.features[name] for name in FEATURE_NAMES] for row in rows], dtype=float)


def choose_threshold(
    normal_scores: np.ndarray, max_fp_rate: float = MAX_FALSE_POSITIVE_RATE
) -> float:
    """Ngưỡng nhỏ nhất mà số dòng bình thường có điểm >= ngưỡng không quá max_fp_rate.

    Gọi s là điểm bình thường xếp giảm dần, k = floor(max_fp_rate · n). Ngưỡng đặt ngay trên
    s[k], nên chỉ các dòng có điểm lớn hơn hẳn s[k] bị gắn cờ, tối đa k dòng.
    """
    if normal_scores.size == 0:
        raise ValueError("Cần ít nhất một dòng bình thường để chọn ngưỡng")
    ordered = np.sort(normal_scores)[::-1]
    k = math.floor(max_fp_rate * ordered.size)
    if k == 0:
        warnings.warn(
            f"Chỉ có {ordered.size} dòng bình thường để chọn ngưỡng, cần ít nhất "
            f"{math.ceil(1 / max_fp_rate)}. Ngưỡng nằm trên điểm lớn nhất, "
            "model gần như không gắn cờ giao dịch nào",
            stacklevel=2,
        )
    return float(np.nextafter(ordered[k], np.inf))


def train_from_features(
    rows: list[FeatureRow], data_seed: int, model_version: str
) -> tuple[ScoringModel, TimeSplit]:
    split = split_by_time(rows)
    forest, raw_min, raw_max = fit_forest(to_matrix(split.train))
    model = ScoringModel(forest, raw_min, raw_max, threshold=1.0, metadata={})

    normal = threshold_rows(split.selection)
    if not normal:
        raise ValueError("5 ngày chọn ngưỡng không có giao dịch bình thường nào ngoài luật")
    model.threshold = choose_threshold(model.score(to_matrix(normal)))
    model.metadata = _metadata(model_version, len(split.train), data_seed, "features.csv")
    model.metadata["thresholdBasis"] = THRESHOLD_BASIS
    return model, split


def threshold_rows(rows: list[FeatureRow]) -> list[FeatureRow]:
    """Giao dịch bình thường không trúng luật nào: phần cảnh báo sai mà model gây thêm.

    Chọn ngưỡng trên mọi giao dịch bình thường thì phần đuôi bị chiếm bởi giao dịch luật đã bắt
    (chi lương hàng loạt, chuyển khoản lớn của merchant). Ngưỡng khi đó cao tới mức model gần
    như không bắt thêm được gì, và lệch hẳn khi khung chọn ngưỡng không có ngày trả lương.
    """
    return [row for row in rows if row.label == 0 and not evaluate_rules(row)]


def synthetic_features(n: int, seed: int) -> np.ndarray:
    """Đặc trưng tổng hợp cho model tạm, cột theo FEATURE_NAMES. Không phải dữ liệu giả lập."""
    rng = np.random.default_rng(seed)
    hour = rng.choice(24, size=n, p=_hour_distribution())
    c5m = rng.poisson(0.1, n)
    c1h = c5m + rng.poisson(0.5, n)
    c24h = c1h + rng.poisson(3, n)
    columns = {
        "log_amount": np.log1p(rng.lognormal(mean=12.5, sigma=1.2, size=n)),
        "amount_to_avg30": rng.lognormal(mean=0.0, sigma=0.5, size=n),
        "tx_count_5m": c5m,
        "tx_count_1h": c1h,
        "tx_count_24h": c24h,
        "is_new_payee": rng.binomial(1, 0.2, n),
        "hour_sin": np.sin(2 * np.pi * hour / 24),
        "hour_cos": np.cos(2 * np.pi * hour / 24),
        "drain_ratio": rng.beta(2, 8, n),
        "recipient_fan_in_24h": rng.poisson(1, n),
        "sender_fan_in_24h": rng.poisson(0.5, n),
        "account_age_days": rng.uniform(30, 1500, n),
    }
    return np.column_stack([columns[name] for name in FEATURE_NAMES]).astype(float)


def _hour_distribution() -> np.ndarray:
    """Tập trung từ 8 giờ đến 22 giờ, rất ít từ 0 giờ đến 5 giờ (ai.md mục 3.2)."""
    weights = np.array(
        [0.2 if h < 6 else 1.0 if h < 8 else 3.0 if h < 22 else 1.0 for h in range(24)]
    )
    return weights / weights.sum()


def train_dev(seed: int = 42, rows: int = DEV_ROWS) -> ScoringModel:
    x = synthetic_features(rows, seed)
    forest, raw_min, raw_max = fit_forest(x)
    model = ScoringModel(forest, raw_min, raw_max, threshold=1.0, metadata={})
    model.threshold = choose_threshold(model.score(x))
    model.metadata = _metadata(DEV_MODEL_VERSION, rows, seed, "synthetic-dev")
    return model


def _metadata(model_version: str, train_rows: int, data_seed: int, source: str) -> dict:
    return {
        "modelVersion": model_version,
        "features": list(FEATURE_NAMES),
        "trainedAt": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "trainRows": train_rows,
        "dataSeed": data_seed,
        "trainingData": source,
        "maxFalsePositiveRate": MAX_FALSE_POSITIVE_RATE,
        "forestParams": FOREST_PARAMS,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Huấn luyện Isolation Forest (ai.md mục 6)")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--features", type=Path, help="File do features.py ghi")
    source.add_argument("--dev", action="store_true", help="Model tạm trên đặc trưng tổng hợp")
    parser.add_argument("--data-seed", type=int, default=42)
    parser.add_argument("--model-version", default=None)
    parser.add_argument("--out", type=Path, default=Path("model"))
    args = parser.parse_args()

    if args.dev:
        model = train_dev(args.data_seed)
        print(f"Model tạm {model.version}: {model.metadata['trainRows']} dòng tổng hợp")
    else:
        version = args.model_version or f"if-{datetime.now(UTC):%Y.%m}.1"
        model, split = train_from_features(read_feature_csv(args.features), args.data_seed, version)
        _print_selection(model, split)
    save_model(model, args.out)
    print(f"Ngưỡng {model.threshold:.4f}, đã lưu vào {args.out}")


def _print_selection(model: ScoringModel, split: TimeSplit) -> None:
    normal = threshold_rows(split.selection)
    anomaly = [row for row in split.selection if row.label == 1]
    print(
        f"Huấn luyện {len(split.train)} dòng, chọn ngưỡng trên {len(split.selection)} dòng, "
        f"đánh giá {len(split.evaluation)} dòng"
    )
    extra = int((model.score(to_matrix(normal)) >= model.threshold).sum())
    print(f"Trên 5 ngày chọn ngưỡng: cảnh báo sai thêm ngoài luật {extra}/{len(normal)}", end="")
    if anomaly:
        caught = int((model.score(to_matrix(anomaly)) >= model.threshold).sum())
        print(f", model bắt được {caught}/{len(anomaly)} giao dịch bất thường")
    else:
        print()


if __name__ == "__main__":
    main()
