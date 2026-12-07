import {
  type AccountGroup,
  buildTransferPlan,
  expectedOutcome,
  HOT_TRANSFERS_PER_SENDER,
  type LoadAccount,
  LOW_BALANCE_AMOUNT,
  LOW_BALANCE_SENDER_COUNT,
  SENDER_COUNT,
  toCsv,
  type TransferResult,
  TRANSFERS_PER_SENDER,
} from './concurrent-transfers.js';

/** Cùng bộ tài khoản createLoadAccounts() tạo: 42 gửi thường, 8 ít tiền, 1 nhận nóng. */
function fakeAccounts(): LoadAccount[] {
  const groups: AccountGroup[] = [
    ...Array<AccountGroup>(SENDER_COUNT - LOW_BALANCE_SENDER_COUNT).fill(
      'sender',
    ),
    ...Array<AccountGroup>(LOW_BALANCE_SENDER_COUNT).fill('low-balance'),
    'hot',
  ];
  return groups.map((group, i) => ({
    group,
    userId: `user-${i}`,
    accountId: `acc-${i}`,
    accountNumber: String(900000000000 + i),
    token: group === 'hot' ? null : `token-${i}`,
  }));
}

describe('buildTransferPlan', () => {
  const accounts = fakeAccounts();
  const byNumber = new Map(accounts.map((a) => [a.accountNumber, a]));
  const plan = buildTransferPlan(accounts);
  const hot = accounts.find((a) => a.group === 'hot')!;

  it('1.000 lệnh, index 0..999 sau khi xáo', () => {
    expect(plan).toHaveLength(1000);
    expect(plan.map((t) => t.index)).toEqual([...Array(1000).keys()]);
  });

  it('mỗi user gửi đúng 20 lệnh: dưới 30 lệnh/phút của rate limit', () => {
    const perSender = new Map<string, number>();
    for (const t of plan) {
      perSender.set(
        t.fromAccountNumber,
        (perSender.get(t.fromAccountNumber) ?? 0) + 1,
      );
    }
    expect(perSender.size).toBe(SENDER_COUNT);
    expect(
      [...perSender.values()].every((n) => n === TRANSFERS_PER_SENDER),
    ).toBe(true);
  });

  it('chia 294 hot, 546 cross, 160 insufficient; hot đều vào tài khoản nóng', () => {
    const hotTransfers = plan.filter((t) => t.scenario === 'hot');
    expect(hotTransfers).toHaveLength(42 * HOT_TRANSFERS_PER_SENDER);
    expect(
      hotTransfers.every((t) => t.toAccountNumber === hot.accountNumber),
    ).toBe(true);
    expect(plan.filter((t) => t.scenario === 'cross')).toHaveLength(546);
    expect(plan.filter((t) => t.scenario === 'insufficient')).toHaveLength(160);
  });

  it('không tự chuyển cho mình, không ai chuyển vào tài khoản ít tiền', () => {
    for (const t of plan) {
      expect(t.toAccountNumber).not.toBe(t.fromAccountNumber);
      expect(byNumber.get(t.toAccountNumber)?.group).not.toBe('low-balance');
    }
  });

  it('chuyển chéo có cả hai chiều A→B và B→A', () => {
    const pairs = new Set(
      plan
        .filter((t) => t.scenario === 'cross')
        .map((t) => `${t.fromAccountNumber}>${t.toAccountNumber}`),
    );
    const reversed = [...pairs].filter((p) => {
      const [from, to] = p.split('>');
      return pairs.has(`${to}>${from}`);
    });
    // Ít nhất mọi cặp (0,1), (2,3), ... đều chuyển qua lại
    expect(reversed.length).toBeGreaterThanOrEqual(42);
  });

  it('lệnh của user ít tiền đều 20.000đ; lệnh thường từ 10.000đ đến 500.000đ', () => {
    for (const t of plan) {
      if (t.scenario === 'insufficient') {
        expect(t.amount).toBe(LOW_BALANCE_AMOUNT);
      } else {
        const amount = Number(t.amount);
        expect(amount).toBeGreaterThanOrEqual(10_000);
        expect(amount).toBeLessThanOrEqual(500_000);
        expect(t.amount).toMatch(/^\d+000\.00$/);
      }
    }
  });

  it('thiếu tài khoản nóng thì báo lỗi', () => {
    expect(() =>
      buildTransferPlan(accounts.filter((a) => a.group !== 'hot')),
    ).toThrow('Thiếu tài khoản nhận nóng');
  });
});

describe('expectedOutcome', () => {
  it('42 x 20 lệnh thường + 8 x 2 lệnh ít tiền completed, 8 x 18 failed', () => {
    expect(expectedOutcome(fakeAccounts())).toEqual({
      completed: 856,
      failed: 144,
    });
  });
});

describe('toCsv', () => {
  const result = (over: Partial<TransferResult>): TransferResult => ({
    index: 0,
    scenario: 'cross',
    fromAccountNumber: '900000000000',
    toAccountNumber: '900000000001',
    amount: '10000.00',
    httpStatus: 201,
    code: 'OK',
    transactionId: 'tx-1',
    startOffsetMs: 0.123,
    latencyMs: 12.3456,
    ...over,
  });

  it('có header, sắp theo index, ms làm tròn 2 chữ số, null thành ô trống', () => {
    const csv = toCsv([
      result({
        index: 1,
        httpStatus: null,
        code: 'TIMEOUT',
        transactionId: null,
      }),
      result({}),
    ]);
    expect(csv.split('\n')).toEqual([
      'index,scenario,fromAccountNumber,toAccountNumber,amount,httpStatus,code,transactionId,startOffsetMs,latencyMs',
      '0,cross,900000000000,900000000001,10000.00,201,OK,tx-1,0.12,12.35',
      '1,cross,900000000000,900000000001,10000.00,,TIMEOUT,,0.12,12.35',
      '',
    ]);
  });

  it('ô có dấu phẩy, nháy kép thì bọc nháy kép', () => {
    const csv = toCsv([result({ code: 'A,"B"' })]);
    expect(csv).toContain(',"A,""B""",');
  });
});
