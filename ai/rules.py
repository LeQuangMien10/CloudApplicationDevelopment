"""4 luật cố định của F6, bản Python để chấm offline (cấu hình A ở docs/phase2/ai.md mục 8).

Phải giữ đúng điều kiện của evaluateFraudRules trong backend/src/fraud/fraud-rules.ts:
- Mọi ngưỡng so bằng >=: đúng bằng ngưỡng là trúng.
- Tỷ lệ so trên đặc trưng dạng số thực. Số tiền so bằng Decimal, chính xác tới đơn vị xu.
- Một giao dịch có thể trúng nhiều luật. Thứ tự kết quả theo RULE_SCORES.
"""

from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal

from features import FeatureRow

# Điểm cố định của từng luật, thang 0 đến 100 (ai.md mục 5)
RULE_SCORES: dict[str, int] = {
    "LARGE_AMOUNT": 60,
    "HIGH_VELOCITY": 50,
    "NEW_PAYEE_LARGE": 70,
    "DRAIN_ACCOUNT": 80,
}


@dataclass(frozen=True)
class RuleConfig:
    """Ngưỡng mặc định, giống DEFAULTS trong backend/src/fraud/fraud-rules.config.ts."""

    large_amount_ratio: float = 10
    large_amount_min_history: int = 3
    velocity_max_count: int = 5
    new_payee_min_amount: Decimal = Decimal("20000000.00")
    drain_ratio: float = 0.9
    drain_min_amount: Decimal = Decimal("1000000.00")


DEFAULT_CONFIG = RuleConfig()


def evaluate_rules(row: FeatureRow, config: RuleConfig = DEFAULT_CONFIG) -> list[str]:
    """Trả mã các luật trúng, theo thứ tự của RULE_SCORES."""
    f = row.features
    matched = {
        "LARGE_AMOUNT": row.completed_count_30d >= config.large_amount_min_history
        and f["amount_to_avg30"] >= config.large_amount_ratio,
        "HIGH_VELOCITY": f["tx_count_5m"] >= config.velocity_max_count,
        "NEW_PAYEE_LARGE": f["is_new_payee"] == 1 and row.amount >= config.new_payee_min_amount,
        "DRAIN_ACCOUNT": f["drain_ratio"] >= config.drain_ratio
        and row.amount >= config.drain_min_amount,
    }
    return [code for code in RULE_SCORES if matched[code]]
