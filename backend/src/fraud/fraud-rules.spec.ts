import { FraudRuleCode } from './entities/fraud-flag.entity.js';
import type { FraudFeatureSet } from './fraud-features.service.js';
import { loadFraudRulesConfig } from './fraud-rules.config.js';
import { evaluateFraudRules } from './fraud-rules.js';

/** Mặc định: A = 10, K = 3, N = 5, M = 20.000.000, D = 0.9, D_min = 1.000.000 */
const config = loadFraudRulesConfig({});

/** Giao dịch bình thường, không trúng luật nào. Từng test chỉ đổi phần cần thử. */
function featureSet(
  overrides: {
    amount?: string;
    completedCount30d?: number;
    features?: Partial<FraudFeatureSet['features']>;
  } = {},
): FraudFeatureSet {
  return {
    transactionId: 'tx-1',
    amount: overrides.amount ?? '500000.00',
    completedCount30d: overrides.completedCount30d ?? 10,
    features: {
      log_amount: 13.12,
      amount_to_avg30: 1.2,
      tx_count_5m: 0,
      tx_count_1h: 1,
      tx_count_24h: 3,
      is_new_payee: 0,
      hour_sin: 0.5,
      hour_cos: -0.87,
      drain_ratio: 0.1,
      recipient_fan_in_24h: 1,
      sender_fan_in_24h: 0,
      account_age_days: 200,
      ...overrides.features,
    },
  };
}

const codes = (set: FraudFeatureSet) =>
  evaluateFraudRules(set, config).map((hit) => hit.ruleCode);

describe('evaluateFraudRules', () => {
  it('giao dịch bình thường không trúng luật nào', () => {
    expect(evaluateFraudRules(featureSet(), config)).toEqual([]);
  });

  describe('LARGE_AMOUNT: amount_to_avg30 >= A và có ít nhất K giao dịch 30 ngày', () => {
    it('đúng bằng A và đúng bằng K thì trúng, điểm 60', () => {
      expect(
        evaluateFraudRules(
          featureSet({
            completedCount30d: 3,
            features: { amount_to_avg30: 10 },
          }),
          config,
        ),
      ).toEqual([{ ruleCode: FraudRuleCode.LARGE_AMOUNT, score: 60 }]);
    });

    it('dưới A thì không trúng', () => {
      expect(
        codes(featureSet({ features: { amount_to_avg30: 9.999 } })),
      ).toEqual([]);
    });

    it('gấp 50 lần nhưng chỉ có K − 1 giao dịch thì không trúng', () => {
      expect(
        codes(
          featureSet({
            completedCount30d: 2,
            features: { amount_to_avg30: 50 },
          }),
        ),
      ).toEqual([]);
    });
  });

  describe('HIGH_VELOCITY: tx_count_5m >= N', () => {
    it('đúng bằng N thì trúng, điểm 50', () => {
      expect(
        evaluateFraudRules(
          featureSet({ features: { tx_count_5m: 5 } }),
          config,
        ),
      ).toEqual([{ ruleCode: FraudRuleCode.HIGH_VELOCITY, score: 50 }]);
    });

    it('N − 1 thì không trúng', () => {
      expect(codes(featureSet({ features: { tx_count_5m: 4 } }))).toEqual([]);
    });
  });

  describe('NEW_PAYEE_LARGE: người nhận mới và amount >= M', () => {
    it('đúng bằng M thì trúng, điểm 70', () => {
      expect(
        evaluateFraudRules(
          featureSet({
            amount: '20000000.00',
            features: { is_new_payee: 1 },
          }),
          config,
        ),
      ).toEqual([{ ruleCode: FraudRuleCode.NEW_PAYEE_LARGE, score: 70 }]);
    });

    it('thiếu 1 xu so với M thì không trúng', () => {
      expect(
        codes(
          featureSet({ amount: '19999999.99', features: { is_new_payee: 1 } }),
        ),
      ).toEqual([]);
    });

    it('người nhận quen thì số tiền lớn cũng không trúng', () => {
      expect(codes(featureSet({ amount: '50000000.00' }))).toEqual([]);
    });
  });

  describe('DRAIN_ACCOUNT: drain_ratio >= D và amount >= D_min', () => {
    it('đúng bằng D và đúng bằng D_min thì trúng, điểm 80', () => {
      expect(
        evaluateFraudRules(
          featureSet({ amount: '1000000.00', features: { drain_ratio: 0.9 } }),
          config,
        ),
      ).toEqual([{ ruleCode: FraudRuleCode.DRAIN_ACCOUNT, score: 80 }]);
    });

    it('chuyển hết số dư nhưng dưới D_min 1 xu thì không trúng', () => {
      expect(
        codes(
          featureSet({ amount: '999999.99', features: { drain_ratio: 1 } }),
        ),
      ).toEqual([]);
    });

    it('dưới D thì không trúng', () => {
      expect(
        codes(
          featureSet({
            amount: '5000000.00',
            features: { drain_ratio: 0.8999 },
          }),
        ),
      ).toEqual([]);
    });
  });

  it('trúng nhiều luật thì trả đủ, thứ tự cố định theo danh sách luật', () => {
    const set = featureSet({
      amount: '30000000.00',
      completedCount30d: 5,
      features: {
        drain_ratio: 0.95,
        is_new_payee: 1,
        tx_count_5m: 7,
        amount_to_avg30: 25,
      },
    });
    expect(evaluateFraudRules(set, config)).toEqual([
      { ruleCode: FraudRuleCode.LARGE_AMOUNT, score: 60 },
      { ruleCode: FraudRuleCode.HIGH_VELOCITY, score: 50 },
      { ruleCode: FraudRuleCode.NEW_PAYEE_LARGE, score: 70 },
      { ruleCode: FraudRuleCode.DRAIN_ACCOUNT, score: 80 },
    ]);
  });

  it('dùng ngưỡng từ cấu hình, không viết cứng', () => {
    const strict = loadFraudRulesConfig({
      FRAUD_VELOCITY_MAX_COUNT: '10',
      FRAUD_NEW_PAYEE_MIN_AMOUNT: '5000000',
    });
    const set = featureSet({
      amount: '6000000.00',
      features: { tx_count_5m: 5, is_new_payee: 1 },
    });
    expect(evaluateFraudRules(set, strict).map((h) => h.ruleCode)).toEqual([
      FraudRuleCode.NEW_PAYEE_LARGE,
    ]);
  });
});
