import { HttpStatus } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuditAction } from '../audit/entities/audit-log.entity.js';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { Account, AccountStatus } from '../accounts/entities/account.entity.js';
import { IdempotencyKey } from './entities/idempotency-key.entity.js';
import { Transaction } from './entities/transaction.entity.js';
import { LedgerPostingService } from './services/ledger-posting.service.js';
import { DepositService } from './deposit.service.js';

vi.mock('crypto', () => ({
  // digest phụ thuộc payload: hash khác nhau khi accountId khác nhau
  createHash: vi.fn(() => ({
    update: vi.fn((x: string) => ({
      digest: vi.fn(() => `hash:${x}`),
    })),
  })),
}));

/** Hash mà service tính cho một cặp (accountId, dto) — khớp mock crypto ở trên. */
function hashOf(accountId: string, dto: { amount: string; content?: string }) {
  return `hash:${JSON.stringify({ accountId, amount: dto.amount, content: dto.content ?? null })}`;
}

describe('DepositService — nạp tiền mô phỏng từ tài khoản quỹ (Operator)', () => {
  const auditService = { log: vi.fn(), logStandalone: vi.fn() };
  const ledgerPostingService = { postTransfer: vi.fn(async () => {}) };

  /** Repo mock theo entity: Account, Transaction, IdempotencyKey. */
  const accountRepo = {
    findOne: vi.fn(),
    createQueryBuilder: vi.fn(),
  };
  const txRepo = {
    create: vi.fn((x) => ({ id: 'tx-1', ...x })),
    save: vi.fn(async (x) => x),
  };
  const idempotencyRepo = {
    createQueryBuilder: vi.fn(),
    findOneBy: vi.fn(),
    findOneByOrFail: vi.fn(async () => ({ id: 'idem-1' })),
    save: vi.fn(async (x) => x),
  };

  const repos = new Map([
    [Account, accountRepo],
    [Transaction, txRepo],
    [IdempotencyKey, idempotencyRepo],
  ]);

  const manager = {
    getRepository: vi.fn((entity) => repos.get(entity)),
  };
  const dataSource = {
    transaction: vi.fn(async (cb: (m: EntityManager) => unknown) =>
      cb(manager as unknown as EntityManager),
    ),
  };

  const service = new DepositService(
    dataSource as unknown as DataSource,
    ledgerPostingService as unknown as LedgerPostingService,
    auditService as unknown as AuditService,
  );

  const operator = { id: 'op-1', role: 'operator' };
  const targetId = 'acc-target-uuid';

  /** Idempotency insert giữ chỗ thành công (raw có dòng). */
  function idempotencyReserved() {
    const qb = {
      insert: vi.fn().mockReturnThis(),
      into: vi.fn().mockReturnThis(),
      values: vi.fn().mockReturnThis(),
      orIgnore: vi.fn().mockReturnThis(),
      execute: vi.fn(async () => ({ raw: [{ id: 'idem-1' }] })),
    };
    idempotencyRepo.createQueryBuilder.mockReturnValue(qb);
    idempotencyRepo.findOneByOrFail.mockResolvedValue({ id: 'idem-1' });
  }

  /** Idempotency insert bỏ qua (đã có key) — findOneBy trả existing. */
  function idempotencyExists(existing: Partial<IdempotencyKey>) {
    const qb = {
      insert: vi.fn().mockReturnThis(),
      into: vi.fn().mockReturnThis(),
      values: vi.fn().mockReturnThis(),
      orIgnore: vi.fn().mockReturnThis(),
      execute: vi.fn(async () => ({ raw: [] })),
    };
    idempotencyRepo.createQueryBuilder.mockReturnValue(qb);
    idempotencyRepo.findOneBy.mockResolvedValue(existing as IdempotencyKey);
  }

  const fund = {
    id: 'acc-fund',
    accountNumber: '000000000000',
    isSystem: true,
    status: AccountStatus.ACTIVE,
    balance: '1000000.00',
  } as Account;
  const target = {
    id: targetId,
    accountNumber: '100000000001',
    isSystem: false,
    status: AccountStatus.ACTIVE,
    balance: '0.00',
  } as Account;

  /** Mock khóa 2 tài khoản + cập nhật số dư RETURNING. */
  function accountsLocked(f: Account, t: Account) {
    accountRepo.findOne.mockImplementation(async ({ where, select }) => {
      void select;
      if (where.accountNumber === '000000000000') return f;
      if (where.id === t.id) return t;
      return null;
    });
    const balanceQb = (rawBalance: string) => ({
      update: vi.fn().mockReturnThis(),
      set: vi.fn().mockReturnThis(),
      where: vi.fn().mockReturnThis(),
      returning: vi.fn().mockReturnThis(),
      execute: vi.fn(async () => ({ raw: [{ balance: rawBalance }] })),
    });
    let call = 0;
    accountRepo.createQueryBuilder.mockImplementation(() =>
      call++ === 0 ? balanceQb('9500000.00') : balanceQb('500000.00'),
    );
  }

  const dto = { amount: '500000.00', content: 'Nạp mô phỏng' };

  beforeEach(() => {
    vi.clearAllMocks();
    idempotencyReserved();
    accountsLocked(fund, target);
    ledgerPostingService.postTransfer.mockResolvedValue(undefined);
  });

  it('operator nạp thành công: khóa quỹ + đích, ghi DEPOSIT COMPLETED, 2 bút toán cân, audit kèm metadata, trả số dư mới', async () => {
    const res = await service.deposit(
      operator as never,
      targetId,
      'key-1',
      dto,
    );

    // khóa quỹ 000000000000 TRƯỚC đích (thứ tự số tài khoản tăng dần)
    const findOneCalls = accountRepo.findOne.mock.calls.map(
      (c) => (c[0] as { where: { accountNumber?: string; id?: string } }).where,
    );
    expect(findOneCalls.some((w) => w.accountNumber === '000000000000')).toBe(
      true,
    );
    expect(findOneCalls.some((w) => w.id === targetId)).toBe(true);

    const createdTx = txRepo.create.mock.calls[0][0] as {
      type: string;
      status: string;
      fromAccountId: string;
      toAccountId: string;
      initiatedBy: string;
    };
    expect(createdTx.type).toBe('deposit');
    expect(createdTx.status).toBe('completed');
    expect(createdTx.fromAccountId).toBe('acc-fund');
    expect(createdTx.toAccountId).toBe(targetId);
    expect(createdTx.initiatedBy).toBe('op-1');

    expect(ledgerPostingService.postTransfer).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        transactionId: 'tx-1',
        fromAccountId: 'acc-fund',
        toAccountId: targetId,
        amount: '500000.00',
        fromBalanceAfter: '9500000.00',
        toBalanceAfter: '500000.00',
      }),
    );

    // idempotency lưu response để gửi lại trả đúng kết quả cũ
    const savedIdem = idempotencyRepo.save.mock.calls[0][0] as {
      transactionId: string;
      responseCode: number;
    };
    expect(savedIdem.transactionId).toBe('tx-1');
    expect(savedIdem.responseCode).toBe(HttpStatus.CREATED);

    expect(auditService.log).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({
        actorId: 'op-1',
        actorRole: 'operator',
        action: AuditAction.DEPOSIT_COMPLETED,
        targetType: 'transaction',
        targetId: 'tx-1',
        metadata: {
          amount: '500000.00',
          accountNumber: '100000000001',
          content: 'Nạp mô phỏng',
        },
      }),
    );

    expect(res).toEqual({
      transactionId: 'tx-1',
      accountNumber: '100000000001',
      amount: '500000.00',
      balance: '500000.00',
    });
  });

  it('gửi lại cùng key cùng nội dung -> trả đúng response cũ, không tạo giao dịch', async () => {
    const old = {
      userId: 'op-1',
      key: 'key-1',
      requestHash: hashOf(targetId, dto),
      responseCode: HttpStatus.CREATED,
      responseBody: { transactionId: 'tx-old', balance: '500000.00' },
    };
    idempotencyExists(old);

    const res = await service.deposit(
      operator as never,
      targetId,
      'key-1',
      dto,
    );

    expect(res).toEqual(old.responseBody);
    expect(txRepo.create).not.toHaveBeenCalled();
    expect(ledgerPostingService.postTransfer).not.toHaveBeenCalled();
  });

  it('cùng key khác nội dung -> 409 IDEMPOTENCY_CONFLICT', async () => {
    idempotencyExists({ requestHash: 'hash-khác-hash cũ', key: 'key-1' });

    const err = await service
      .deposit(operator as never, targetId, 'key-1', dto)
      .then(
        () => null,
        (e) => e,
      );

    expect(err).toBeInstanceOf(AppException);
    expect(err.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('cùng key cùng body nhưng KHÁC accountId -> 409, không trả response của tài khoản kia', async () => {
    // accountId nằm ở URL param — phải nằm trong hash, nếu không replay cho
    // tài khoản khác sẽ trả response cũ của tài khoản cũ mà không nạp tiền
    idempotencyExists({
      requestHash: hashOf(targetId, dto),
      key: 'key-1',
      responseCode: HttpStatus.CREATED,
      responseBody: { transactionId: 'tx-old', balance: '500000.00' },
    });

    const otherAccountId = 'acc-different-uuid';
    const err = await service
      .deposit(operator as never, otherAccountId, 'key-1', dto)
      .then(
        () => null,
        (e) => e,
      );

    expect(err).toBeInstanceOf(AppException);
    expect(err.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('tài khoản không tồn tại -> 404 TARGET_ACCOUNT_NOT_FOUND', async () => {
    accountRepo.findOne.mockImplementation(async ({ where }) =>
      where.accountNumber === '000000000000' ? fund : null,
    );

    const err = await service
      .deposit(operator as never, 'acc-khong-ton-tai', 'key-1', dto)
      .then(
        () => null,
        (e) => e,
      );

    expect(err).toBeInstanceOf(AppException);
    expect(err.code).toBe('TARGET_ACCOUNT_NOT_FOUND');
  });

  it('nạp vào chính tài khoản quỹ -> 422 CANNOT_MODIFY_SYSTEM_ACCOUNT', async () => {
    accountsLocked(fund, fund);
    const err = await service
      .deposit(operator as never, 'acc-fund', 'key-1', dto)
      .then(
        () => null,
        (e) => e,
      );

    expect(err).toBeInstanceOf(AppException);
    expect(err.code).toBe('CANNOT_MODIFY_SYSTEM_ACCOUNT');
  });

  it('tài khoản đích frozen -> 422 TARGET_ACCOUNT_NOT_ACTIVE (nạp là tiền vào, chặn như nhận chuyển khoản)', async () => {
    accountsLocked(fund, {
      ...target,
      status: AccountStatus.FROZEN,
    } as Account);

    const err = await service
      .deposit(operator as never, targetId, 'key-1', dto)
      .then(
        () => null,
        (e) => e,
      );

    expect(err).toBeInstanceOf(AppException);
    expect(err.code).toBe('TARGET_ACCOUNT_NOT_ACTIVE');
    expect(txRepo.create).not.toHaveBeenCalled();
  });

  it('vượt hạn mức 1 tỷ -> 400 AMOUNT_LIMIT_EXCEEDED, không mở DB transaction', async () => {
    const err = await service
      .deposit(operator as never, targetId, 'key-1', {
        amount: '1000000000.01',
      })
      .then(
        () => null,
        (e) => e,
      );

    expect(err).toBeInstanceOf(AppException);
    expect(err.code).toBe('AMOUNT_LIMIT_EXCEEDED');
    expect(err.getStatus()).toBe(400);
    expect(err.details).toEqual({ maxAmount: '1000000000.00' });
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('thiếu Idempotency-Key -> 400 IDEMPOTENCY_KEY_REQUIRED', async () => {
    const err = await service
      .deposit(operator as never, targetId, undefined, dto)
      .then(
        () => null,
        (e) => e,
      );

    expect(err).toBeInstanceOf(AppException);
    expect(err.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('key dài quá 64 ký tự -> 400 VALIDATION_ERROR', async () => {
    const err = await service
      .deposit(operator as never, targetId, 'x'.repeat(65), dto)
      .then(
        () => null,
        (e) => e,
      );

    expect(err).toBeInstanceOf(AppException);
    expect(err.code).toBe('VALIDATION_ERROR');
  });
});
