import { toMinorUnits } from '../common/money.js';
import { FraudRuleCode } from './entities/fraud-flag.entity.js';
import type { FraudFeatureSet } from './fraud-features.service.js';
import type { FraudRulesConfig } from './fraud-rules.config.js';

/** Điểm cố định của từng luật, thang 0 đến 100 (docs/phase2/ai.md mục 5). */
export const FRAUD_RULE_SCORES = {
  [FraudRuleCode.LARGE_AMOUNT]: 60,
  [FraudRuleCode.HIGH_VELOCITY]: 50,
  [FraudRuleCode.NEW_PAYEE_LARGE]: 70,
  [FraudRuleCode.DRAIN_ACCOUNT]: 80,
} as const;

export type FraudRuleHitCode = keyof typeof FRAUD_RULE_SCORES;

export interface FraudRuleHit {
  ruleCode: FraudRuleHitCode;
  score: number;
}

/**
 * Phụ trách: TV3 Nhật. Chấm 4 luật cố định của F6 trên đặc trưng đã tính. Hàm thuần, không
 * đọc DB, để evaluate.py chấm offline theo đúng điều kiện này (cấu hình A ở ai.md mục 8).
 *
 * - Mọi ngưỡng so bằng >=: đúng bằng ngưỡng là trúng.
 * - Tỷ lệ so trên đặc trưng dạng số thực. Số tiền so bằng BigInt theo đơn vị nhỏ nhất,
 *   không qua number.
 * - Một giao dịch có thể trúng nhiều luật, mỗi luật một kết quả. Thứ tự theo FRAUD_RULE_SCORES.
 */
export function evaluateFraudRules(
  { amount, completedCount30d, features: f }: FraudFeatureSet,
  config: FraudRulesConfig,
): FraudRuleHit[] {
  const amountMinor = toMinorUnits(amount);
  const matched: Record<FraudRuleHitCode, boolean> = {
    [FraudRuleCode.LARGE_AMOUNT]:
      completedCount30d >= config.largeAmountMinHistory &&
      f.amount_to_avg30 >= config.largeAmountRatio,
    [FraudRuleCode.HIGH_VELOCITY]: f.tx_count_5m >= config.velocityMaxCount,
    [FraudRuleCode.NEW_PAYEE_LARGE]:
      f.is_new_payee === 1 &&
      amountMinor >= toMinorUnits(config.newPayeeMinAmount),
    [FraudRuleCode.DRAIN_ACCOUNT]:
      f.drain_ratio >= config.drainRatio &&
      amountMinor >= toMinorUnits(config.drainMinAmount),
  };

  return (Object.keys(FRAUD_RULE_SCORES) as FraudRuleHitCode[])
    .filter((ruleCode) => matched[ruleCode])
    .map((ruleCode) => ({ ruleCode, score: FRAUD_RULE_SCORES[ruleCode] }));
}
