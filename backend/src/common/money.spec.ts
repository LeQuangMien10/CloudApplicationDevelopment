import {
  AMOUNT_REGEX,
  exceedsTransactionLimit,
  normalizeAmount,
  toMinorUnits,
} from './money.js';

describe('AMOUNT_REGEX', () => {
  it.each(['1', '100000', '1500000.5', '1500000.50', '9999999999999999.99'])(
    'chấp nhận %s',
    (v) => {
      expect(AMOUNT_REGEX.test(v)).toBe(true);
    },
  );

  it.each([
    '0',
    '0.00',
    '-1',
    '1.234',
    '1e5',
    'abc',
    '',
    ' 1',
    '10000000000000000',
  ])('từ chối %s', (v) => {
    expect(AMOUNT_REGEX.test(v)).toBe(false);
  });
});

describe('normalizeAmount', () => {
  it.each([
    ['1000', '1000.00'],
    ['1000.5', '1000.50'],
    ['1000.50', '1000.50'],
    ['0001000.5', '1000.50'],
    ['0.01', '0.01'],
    ['00.5', '0.50'],
    ['9999999999999999.99', '9999999999999999.99'],
  ])('%s → %s', (input, expected) => {
    expect(normalizeAmount(input)).toBe(expected);
  });
});

describe('toMinorUnits', () => {
  it.each([
    ['1000', 100000n],
    ['1000.5', 100050n],
    ['1000.05', 100005n],
    ['0.01', 1n],
    ['9999999999999999.99', 999999999999999999n],
  ])('%s → %s', (input, expected) => {
    expect(toMinorUnits(input)).toBe(expected);
  });
});

describe('exceedsTransactionLimit (hạn mức 1 tỷ đồng mỗi giao dịch)', () => {
  it.each([
    '1',
    '999999999.99',
    '1000000000',
    '1000000000.00',
    '0001000000000',
  ])('không vượt: %s', (v) => {
    expect(exceedsTransactionLimit(v)).toBe(false);
  });

  it.each([
    '1000000000.01',
    '1000000001',
    '10000000000',
    '9999999999999999.99',
  ])('vượt: %s', (v) => {
    expect(exceedsTransactionLimit(v)).toBe(true);
  });
});
