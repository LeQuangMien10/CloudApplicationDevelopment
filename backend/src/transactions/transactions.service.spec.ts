import { HttpStatus } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { Account, AccountStatus } from '../accounts/entities/account.entity.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { IdempotencyKey } from './entities/idempotency-key.entity.js';
import { Transaction } from './entities/transaction.entity.js';
import { LedgerPostingService } from './services/ledger-posting.service.js';
import { TransactionsService } from './transactions.service.js';

describe('TransactionsService.transfer — chặn tài khoản quỹ', () => {
  const auditService = { log: vi.fn() };
  const ledgerPostingService = { postTransfer: vi.fn() };
  const outboxService = { enqueue: vi.fn() };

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

  const repos = new Map<unknown, unknown>([
    [Account, accountRepo],
    [Transaction, txRepo],
    [IdempotencyKey, idempotencyRepo],
  ]);

  const queryRunner = {
    isTransactionActive: false,
    connect: vi.fn(async () => {}),
    startTransaction: vi.fn(async () => {
      queryRunner.isTransactionActive = true;
    }),
    commitTransaction: vi.fn(async () => {
      queryRunner.isTransactionActive = false;
    }),
    rollbackTransaction: vi.fn(async () => {
      queryRunner.isTransactionActive = false;
    }),
    release: vi.fn(async () => {}),
    manager: { getRepository: vi.fn((entity) => repos.get(entity)) },
  };
  const dataSource = {
    createQueryRunner: vi.fn(() => queryRunner),
    // Chỉ recordFailedTransfer gọi dataSource.transaction
    transaction: vi.fn(),
  };

  const service = new TransactionsService(
    txRepo as unknown as Repository<Transaction>,
    accountRepo as unknown as Repository<Account>,
    idempotencyRepo as unknown as Repository<IdempotencyKey>,
    dataSource as unknown as DataSource,
    ledgerPostingService as unknown as LedgerPostingService,
    auditService as unknown as AuditService,
    outboxService as unknown as OutboxService,
  );

  const fund = {
    id: 'acc-fund',
    userId: 'admin-1',
    accountNumber: '000000000000',
    isSystem: true,
    status: AccountStatus.ACTIVE,
    // Quỹ đang dương: vẫn phải bị chặn, không rơi xuống INSUFFICIENT_FUNDS
    balance: '5000000.00',
  } as Account;
  const customerAccount = {
    id: 'acc-an',
    userId: 'user-an',
    accountNumber: '100000000001',
    isSystem: false,
    status: AccountStatus.ACTIVE,
    balance: '5000000.00',
  } as Account;

  /**
   * Mock findOne theo where như PostgreSQL: id + userId cho bên gửi, accountNumber cho
   * bên nhận, và lọc isSystem nếu câu truy vấn có điều kiện này.
   */
  function accountsExist(...accounts: Account[]) {
    accountRepo.findOne.mockImplementation(async ({ where }) => {
      const candidates = accounts.filter(
        (a) => where.isSystem === undefined || a.isSystem === where.isSystem,
      );
      if (where.accountNumber) {
        return (
          candidates.find((a) => a.accountNumber === where.accountNumber) ??
          null
        );
      }
      return (
        candidates.find(
          (a) => a.id === where.id && a.userId === where.userId,
        ) ?? null
      );
    });
  }

  /** Mọi câu lấy tài khoản đều lọc isSystem = false: quỹ không bao giờ bị khóa dòng. */
  function expectEveryAccountQueryExcludesFund() {
    expect(accountRepo.findOne).toHaveBeenCalled();
    for (const [options] of accountRepo.findOne.mock.calls) {
      expect(options.where.isSystem).toBe(false);
    }
  }

  function expectNothingWritten() {
    // Không cập nhật số dư, không ghi giao dịch, sổ cái, idempotency, audit, outbox
    expect(accountRepo.createQueryBuilder).not.toHaveBeenCalled();
    expect(txRepo.save).not.toHaveBeenCalled();
    expect(ledgerPostingService.postTransfer).not.toHaveBeenCalled();
    expect(idempotencyRepo.save).not.toHaveBeenCalled();
    expect(auditService.log).not.toHaveBeenCalled();
    expect(outboxService.enqueue).not.toHaveBeenCalled();
    // Rollback giữ chỗ Idempotency-Key và không lưu giao dịch failed
    expect(queryRunner.rollbackTransaction).toHaveBeenCalledTimes(1);
    expect(queryRunner.commitTransaction).not.toHaveBeenCalled();
    expect(dataSource.transaction).not.toHaveBeenCalled();
    expect(queryRunner.release).toHaveBeenCalledTimes(1);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    queryRunner.isTransactionActive = false;
    // Giữ chỗ Idempotency-Key thành công (raw có dòng)
    idempotencyRepo.createQueryBuilder.mockReturnValue({
      insert: vi.fn().mockReturnThis(),
      into: vi.fn().mockReturnThis(),
      values: vi.fn().mockReturnThis(),
      orIgnore: vi.fn().mockReturnThis(),
      execute: vi.fn(async () => ({ raw: [{ id: 'idem-1' }] })),
    });
    accountsExist(fund, customerAccount);
  });

  it('khách chuyển vào tài khoản quỹ: 404 TARGET_ACCOUNT_NOT_FOUND, không ghi gì', async () => {
    const err = await service
      .transfer({ id: 'user-an', role: 'customer' } as never, 'key-1', {
        fromAccountId: customerAccount.id,
        toAccountNumber: fund.accountNumber,
        amount: '1000.00',
      })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppException);
    expect((err as AppException).code).toBe('TARGET_ACCOUNT_NOT_FOUND');
    expect((err as AppException).getStatus()).toBe(HttpStatus.NOT_FOUND);
    // Cùng message với số tài khoản không tồn tại, không lộ là quỹ có thật
    expect((err as AppException).message).toBe(
      'Không tìm thấy tài khoản người nhận',
    );
    expectNothingWritten();
    expectEveryAccountQueryExcludesFund();
  });

  it('admin chuyển từ tài khoản quỹ đang dương: 404 SENDER_ACCOUNT_NOT_FOUND, không ghi gì', async () => {
    const err = await service
      .transfer({ id: 'admin-1', role: 'admin' } as never, 'key-2', {
        fromAccountId: fund.id,
        toAccountNumber: customerAccount.accountNumber,
        amount: '1000.00',
      })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AppException);
    expect((err as AppException).code).toBe('SENDER_ACCOUNT_NOT_FOUND');
    expect((err as AppException).getStatus()).toBe(HttpStatus.NOT_FOUND);
    expect((err as AppException).message).toBe(
      'Không tìm thấy tài khoản người gửi',
    );
    expectNothingWritten();
    expectEveryAccountQueryExcludesFund();
  });

  it('admin chuyển từ quỹ tới chính quỹ: 404 SENDER_ACCOUNT_NOT_FOUND, không lộ SAME_ACCOUNT', async () => {
    const err = await service
      .transfer({ id: 'admin-1', role: 'admin' } as never, 'key-3', {
        fromAccountId: fund.id,
        toAccountNumber: fund.accountNumber,
        amount: '1000.00',
      })
      .catch((e: unknown) => e);

    expect((err as AppException).code).toBe('SENDER_ACCOUNT_NOT_FOUND');
    expectNothingWritten();
  });
});
