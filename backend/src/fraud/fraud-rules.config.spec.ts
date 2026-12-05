import { loadFraudRulesConfig } from './fraud-rules.config.js';

describe('loadFraudRulesConfig', () => {
  it('không đặt biến nào thì dùng mặc định theo ai.md mục 5', () => {
    expect(loadFraudRulesConfig({})).toEqual({
      largeAmountRatio: 10,
      largeAmountMinHistory: 3,
      velocityMaxCount: 5,
      newPayeeMinAmount: '20000000.00',
      drainRatio: 0.9,
      drainMinAmount: '1000000.00',
    });
  });

  it('đọc giá trị từ biến môi trường, bỏ khoảng trắng thừa, chuẩn hóa số tiền', () => {
    expect(
      loadFraudRulesConfig({
        FRAUD_LARGE_AMOUNT_RATIO: ' 7.5 ',
        FRAUD_LARGE_AMOUNT_MIN_HISTORY: '5',
        FRAUD_VELOCITY_MAX_COUNT: '10',
        FRAUD_NEW_PAYEE_MIN_AMOUNT: '15000000',
        FRAUD_DRAIN_RATIO: '1',
        FRAUD_DRAIN_MIN_AMOUNT: '500000.5',
      }),
    ).toEqual({
      largeAmountRatio: 7.5,
      largeAmountMinHistory: 5,
      velocityMaxCount: 10,
      newPayeeMinAmount: '15000000.00',
      drainRatio: 1,
      drainMinAmount: '500000.50',
    });
  });

  it('biến rỗng coi như không đặt', () => {
    expect(
      loadFraudRulesConfig({ FRAUD_NEW_PAYEE_MIN_AMOUNT: '' })
        .newPayeeMinAmount,
    ).toBe('20000000.00');
  });

  it.each(['0', '-1', '1.5', 'abc', '007'])(
    'số lượng "%s" không phải số nguyên dương thì báo lỗi',
    (value) => {
      expect(() =>
        loadFraudRulesConfig({ FRAUD_VELOCITY_MAX_COUNT: value }),
      ).toThrow('FRAUD_VELOCITY_MAX_COUNT phải là số nguyên dương');
    },
  );

  it.each(['0', '0.0', '-2', 'abc', '1e3', '.5'])(
    'tỷ lệ "%s" không phải số dương thì báo lỗi',
    (value) => {
      expect(() =>
        loadFraudRulesConfig({ FRAUD_LARGE_AMOUNT_RATIO: value }),
      ).toThrow('FRAUD_LARGE_AMOUNT_RATIO phải là số dương');
    },
  );

  it('tỷ lệ drain lớn hơn 1 thì báo lỗi', () => {
    expect(() => loadFraudRulesConfig({ FRAUD_DRAIN_RATIO: '1.2' })).toThrow(
      'FRAUD_DRAIN_RATIO phải nằm trong khoảng (0, 1]',
    );
  });

  it.each(['0', '-100', '1000.555', '1,000', '20tr'])(
    'số tiền "%s" không hợp lệ thì báo lỗi',
    (value) => {
      expect(() =>
        loadFraudRulesConfig({ FRAUD_DRAIN_MIN_AMOUNT: value }),
      ).toThrow('FRAUD_DRAIN_MIN_AMOUNT phải là số tiền dương');
    },
  );
});
