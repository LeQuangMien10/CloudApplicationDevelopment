"""Đánh giá luật, model và luật kết hợp model trên tập đánh giá (docs/phase2/ai.md mục 8).

    python features.py --data data/out --out data/out/features.csv
    python evaluate.py --features data/out/features.csv --out data/out/evaluation.json

- Huấn luyện lại bằng train_from_features với cùng dữ liệu và seed, nên chạy lại ra đúng số liệu.
- Ba cấu hình: A chỉ luật, B chỉ model, C luật hoặc model.
- Chỉ số tính trên 15 ngày đánh giá, chỉ giao dịch completed (giao dịch failed không có đặc trưng).
- Ngoài ngưỡng mặc định, chấm thêm nhiều mức cảnh báo sai. Mỗi mức chọn ngưỡng lại trên 5 ngày
  chọn ngưỡng, không nhìn tập đánh giá.
- Đối chiếu với cách chọn ngưỡng ban đầu của spec (trên mọi giao dịch bình thường, kể cả giao
  dịch luật đã bắt) để thấy vì sao đổi.
"""

from __future__ import annotations

import argparse
import json
from collections import defaultdict
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
from sklearn.metrics import roc_auc_score

from features import FeatureRow, read_feature_csv
from rules import evaluate_rules
from train import (
    MAX_FALSE_POSITIVE_RATE,
    choose_threshold,
    threshold_rows,
    to_matrix,
    train_from_features,
)

# Các mức cảnh báo sai thêm ngoài luật dùng để chọn ngưỡng cho B và C
FALSE_POSITIVE_RATES = (0.001, 0.0025, 0.005, 0.01, 0.02, 0.05)
# Ba loại luật không bắt được (ai.md mục 3.3): chỗ để xem model có thêm giá trị không
HARD_TYPES = ("MULE_FAN_IN", "ODD_HOUR_LARGE", "SUBTLE_COMBO")


@dataclass
class Metrics:
    flagged: int
    true_positives: int
    false_positives: int
    precision: float
    recall: float
    f1: float
    false_positives_per_1000: float
    group_recall: float
    recall_by_type: dict[str, float]
    group_recall_by_type: dict[str, float]


def compute_metrics(rows: list[FeatureRow], flagged: np.ndarray) -> Metrics:
    """Chỉ số của một cấu hình. flagged[i] là cảnh báo cho rows[i]."""
    labels = np.array([row.label for row in rows], dtype=bool)
    flagged = np.asarray(flagged, dtype=bool)
    tp = int((flagged & labels).sum())
    fp = int((flagged & ~labels).sum())
    n_normal = int((~labels).sum())
    n_anomaly = int(labels.sum())
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / n_anomaly if n_anomaly else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0

    by_type: dict[str, list[bool]] = defaultdict(list)
    groups: dict[tuple[str, str], bool] = {}
    for row, hit in zip(rows, flagged, strict=True):
        if not row.label:
            continue
        by_type[row.anomaly_type].append(bool(hit))
        # Theo mẫu (ai.md mục 3.3): bắt được nếu ít nhất một giao dịch của mẫu bị gắn cờ
        key = (row.anomaly_type, row.anomaly_group_id or row.transaction_id)
        groups[key] = groups.get(key, False) or bool(hit)

    groups_by_type: dict[str, list[bool]] = defaultdict(list)
    for (anomaly_type, _), hit in groups.items():
        groups_by_type[anomaly_type].append(hit)

    return Metrics(
        flagged=int(flagged.sum()),
        true_positives=tp,
        false_positives=fp,
        precision=precision,
        recall=recall,
        f1=f1,
        false_positives_per_1000=1000 * fp / n_normal if n_normal else 0.0,
        group_recall=sum(groups.values()) / len(groups) if groups else 0.0,
        recall_by_type={t: sum(v) / len(v) for t, v in sorted(by_type.items())},
        group_recall_by_type={t: sum(v) / len(v) for t, v in sorted(groups_by_type.items())},
    )


def rule_flags(rows: list[FeatureRow]) -> np.ndarray:
    return np.array([bool(evaluate_rules(row)) for row in rows], dtype=bool)


def extra_false_positives_per_1000(
    rows: list[FeatureRow], rules: np.ndarray, by_model: np.ndarray
) -> float:
    """Cảnh báo sai model gây thêm ngoài luật, trên 1.000 giao dịch bình thường."""
    labels = np.array([row.label for row in rows], dtype=bool)
    extra = by_model & ~rules & ~labels
    return 1000 * int(extra.sum()) / int((~labels).sum())


def evaluate(rows: list[FeatureRow], data_seed: int) -> dict:
    model, split = train_from_features(rows, data_seed, "if-eval")
    evaluation = split.evaluation

    rules = rule_flags(evaluation)
    scores = model.score(to_matrix(evaluation))
    selection_scores = model.score(to_matrix(threshold_rows(split.selection)))
    # Cách chọn ngưỡng ban đầu: mọi giao dịch bình thường, kể cả giao dịch luật đã bắt
    all_normal = [row for row in split.selection if row.label == 0]
    all_normal_scores = model.score(to_matrix(all_normal))

    def level(rate: float, basis: np.ndarray) -> dict:
        threshold = choose_threshold(basis, rate)
        by_model = scores >= threshold
        return {
            "maxFalsePositiveRate": rate,
            "threshold": threshold,
            "extraFalsePositivesPer1000": extra_false_positives_per_1000(
                evaluation, rules, by_model
            ),
            "B": asdict(compute_metrics(evaluation, by_model)),
            "C": asdict(compute_metrics(evaluation, rules | by_model)),
        }

    by_model = scores >= model.threshold
    labels = np.array([row.label for row in evaluation], dtype=bool)
    return {
        "dataSeed": data_seed,
        "rows": {
            "train": len(split.train),
            "selection": len(split.selection),
            "evaluation": len(evaluation),
            "evaluationAnomalies": int(labels.sum()),
        },
        "threshold": model.threshold,
        "maxFalsePositiveRate": MAX_FALSE_POSITIVE_RATE,
        "extraFalsePositivesPer1000": extra_false_positives_per_1000(evaluation, rules, by_model),
        "configs": {
            "A": asdict(compute_metrics(evaluation, rules)),
            "B": asdict(compute_metrics(evaluation, by_model)),
            "C": asdict(compute_metrics(evaluation, rules | by_model)),
        },
        "levels": [level(rate, selection_scores) for rate in FALSE_POSITIVE_RATES],
        "originalBasis": level(MAX_FALSE_POSITIVE_RATE, all_normal_scores),
        "auc": _auc(evaluation, scores),
        # Điểm model theo loại, để xem loại nào model khó tách khỏi bình thường
        "medianScoreByType": _median_scores(evaluation, scores),
    }


def _auc(rows: list[FeatureRow], scores: np.ndarray) -> dict[str, float]:
    """AUC của điểm model: chung, và từng loại bất thường so với giao dịch bình thường."""
    labels = np.array([row.label for row in rows])
    result = {"ALL": float(roc_auc_score(labels, scores))}
    for anomaly_type in sorted({row.anomaly_type for row in rows if row.label}):
        mask = np.array([not row.label or row.anomaly_type == anomaly_type for row in rows])
        result[anomaly_type] = float(roc_auc_score(labels[mask], scores[mask]))
    return result


def _median_scores(rows: list[FeatureRow], scores: np.ndarray) -> dict[str, float]:
    by_type: dict[str, list[float]] = defaultdict(list)
    for row, score in zip(rows, scores, strict=True):
        by_type[row.anomaly_type or "NORMAL"].append(float(score))
    return {t: float(np.median(v)) for t, v in sorted(by_type.items())}


def print_report(result: dict) -> None:
    r = result["rows"]
    print(
        f"Huấn luyện {r['train']} dòng, đánh giá {r['evaluation']} dòng "
        f"({r['evaluationAnomalies']} bất thường). Ngưỡng {result['threshold']:.4f}, "
        f"cảnh báo sai thêm ngoài luật {result['extraFalsePositivesPer1000']:.1f}/1000"
    )
    print("\nCấu hình | precision | recall | F1 | sai/1000 | recall theo mẫu")
    for name, m in result["configs"].items():
        print(
            f"{name} | {m['precision']:.3f} | {m['recall']:.3f} | {m['f1']:.3f} | "
            f"{m['false_positives_per_1000']:.1f} | {m['group_recall']:.3f}"
        )

    print("\nRecall theo loại (giao dịch / mẫu)")
    for t in result["configs"]["A"]["recall_by_type"]:
        cells = [
            f"{m['recall_by_type'][t]:.2f}/{m['group_recall_by_type'][t]:.2f}"
            for m in result["configs"].values()
        ]
        print(f"{t}: A {cells[0]}  B {cells[1]}  C {cells[2]}")

    print(
        "\nMức | ngưỡng | sai thêm/1000 | C recall | C theo mẫu | C sai/1000 | C precision"
        " | MULE/ODD/SUBTLE"
    )
    for level in [*result["levels"], result["originalBasis"]]:
        c = level["C"]
        hard = "/".join(f"{c['recall_by_type'].get(t, 0):.2f}" for t in HARD_TYPES)
        tag = " cách cũ" if level is result["originalBasis"] else ""
        print(
            f"{level['maxFalsePositiveRate']:.4f}{tag} | {level['threshold']:.4f} | "
            f"{level['extraFalsePositivesPer1000']:.1f} | {c['recall']:.3f} | "
            f"{c['group_recall']:.3f} | {c['false_positives_per_1000']:.1f} | "
            f"{c['precision']:.3f} | {hard}"
        )

    print("\nAUC của điểm model, trung vị điểm")
    for t, auc in result["auc"].items():
        median = result["medianScoreByType"].get(t)
        print(f"{t}: AUC {auc:.3f}" + (f", trung vị {median:.3f}" if median is not None else ""))
    print(f"NORMAL: trung vị {result['medianScoreByType']['NORMAL']:.3f}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Đánh giá luật và model (ai.md mục 8)")
    parser.add_argument("--features", type=Path, default=Path("data/out/features.csv"))
    parser.add_argument("--data-seed", type=int, default=42)
    parser.add_argument("--out", type=Path, default=None, help="Ghi kết quả dạng JSON")
    args = parser.parse_args()

    result = evaluate(read_feature_csv(args.features), args.data_seed)
    print_report(result)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"\nĐã ghi {args.out}")


if __name__ == "__main__":
    main()
