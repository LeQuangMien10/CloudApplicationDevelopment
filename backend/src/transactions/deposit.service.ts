import { createHash } from 'crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { SYSTEM_ACCOUNT_NUMBER } from '../accounts/account-number.util.js';
import {
  exceedsTransactionLimit,
  MAX_TRANSACTION_AMOUNT,
} from '../common/money.js';
import { Account, AccountStatus } from '../accounts/entities/account.entity.js';
import { AuditAction } from '../audit/entities/audit-log.entity.js';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/exceptions/app.exception.js';
import type { RequestUser } from '../auth/jwt.strategy.js';
import { OperatorDepositDto } from './dto/operator-deposit.dto.js';
import { IdempotencyKey } from './entities/idempotency-key.entity.js';
import {
  Transaction,
  TransactionStatus,
  TransactionType,
} from './entities/transaction.entity.js';
import { LedgerPostingService } from './services/ledger-posting.service.js';

export interface DepositResult {
  transactionId: string;
  accountNumber: string;
  amount: string;
  balance: string;
}

/**
 * F-Nạp tiền: Operator nạp tiền mô phỏng từ tài khoản quỹ vào tài khoản khách.
 * Cùng pattern với transfer: Idempotency-Key bắt buộc, khóa 2 tài khoản theo
 * thứ tự số tài khoản tăng dần, kiểm tra sau khi khóa, 1 transaction ghi
 * giao dịch DEPOSIT + 2 bút toán (qua LedgerPostingService) + audit log.
 * Quỹ được phép âm; đích phải active và không phải quỹ.
 */
@Injectable()
export class DepositService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly ledgerPostingService: LedgerPostingService,
    private readonly auditService: AuditService,
  ) {}

  async deposit(
    operator: RequestUser,
    accountId: string,
    idempotencyKey: string | undefined,
    dto: OperatorDepositDto,
  ): Promise<DepositResult> {
    if (!idempotencyKey) {
      throw new AppException(
        'IDEMPOTENCY_KEY_REQUIRED',
        'Idempotency-Key là bắt buộc',
        HttpStatus.BAD_REQUEST,
      );
    }
    if (idempotencyKey.length > 64) {
      throw new AppException(
        'VALIDATION_ERROR',
        'Dữ liệu không hợp lệ',
        HttpStatus.BAD_REQUEST,
        ['Idempotency-Key không được vượt quá 64 ký tự'],
      );
    }
    // Hạn mức mỗi giao dịch, chung với chuyển khoản (common/money.ts)
    if (exceedsTransactionLimit(dto.amount)) {
      throw new AppException(
        'AMOUNT_LIMIT_EXCEEDED',
        'Số tiền mỗi giao dịch không được vượt quá 1.000.000.000đ',
        HttpStatus.BAD_REQUEST,
        { maxAmount: MAX_TRANSACTION_AMOUNT },
      );
    }

    // Hash PHẢI gồm accountId (nằm ở URL param, ngoài body) — nếu chỉ hash
    // body thì replay cùng key/cùng amount cho tài khoản khác sẽ trả response
    // cũ của tài khoản cũ mà không nạp tiền
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify({
          accountId,
          amount: dto.amount,
          content: dto.content ?? null,
        }),
      )
      .digest('hex');

    return this.dataSource.transaction(async (manager: EntityManager) => {
      const accountRepo = manager.getRepository(Account);
      const txRepo = manager.getRepository(Transaction);
      const idempotencyRepo = manager.getRepository(IdempotencyKey);

      // 1. Giữ chỗ idempotency key: trùng (userId, key) là đã gửi trước đó
      const reservation = await idempotencyRepo
        .createQueryBuilder()
        .insert()
        .into(IdempotencyKey)
        .values({
          userId: operator.id,
          key: idempotencyKey,
          requestHash,
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        })
        .orIgnore()
        .execute();

      if (reservation.raw.length === 0) {
        const existingKey = await idempotencyRepo.findOneBy({
          userId: operator.id,
          key: idempotencyKey,
        });
        if (!existingKey || existingKey.requestHash !== requestHash) {
          throw new AppException(
            'IDEMPOTENCY_CONFLICT',
            'Idempotency-Key đã được sử dụng với yêu cầu khác',
            HttpStatus.CONFLICT,
          );
        }
        return existingKey.responseBody as DepositResult;
      }
      const idempotency = await idempotencyRepo.findOneByOrFail({
        userId: operator.id,
        key: idempotencyKey,
      });

      // 2. Khóa quỹ và tài khoản đích theo thứ tự số tài khoản tăng dần —
      // quỹ 000000000000 luôn nhỏ nhất nên thực tế khóa quỹ trước
      const targetMeta = await accountRepo.findOne({
        where: { id: accountId },
        select: { id: true, accountNumber: true },
      });
      const shouldLockFundFirst =
        SYSTEM_ACCOUNT_NUMBER < (targetMeta?.accountNumber ?? '');

      let fund: Account | null = null;
      let target: Account | null = null;
      if (shouldLockFundFirst) {
        fund = await accountRepo.findOne({
          where: { accountNumber: SYSTEM_ACCOUNT_NUMBER },
          lock: { mode: 'pessimistic_write' },
        });
        target = await accountRepo.findOne({
          where: { id: accountId },
          lock: { mode: 'pessimistic_write' },
        });
      } else {
        target = await accountRepo.findOne({
          where: { id: accountId },
          lock: { mode: 'pessimistic_write' },
        });
        fund = await accountRepo.findOne({
          where: { accountNumber: SYSTEM_ACCOUNT_NUMBER },
          lock: { mode: 'pessimistic_write' },
        });
      }

      if (!target) {
        throw new AppException(
          'TARGET_ACCOUNT_NOT_FOUND',
          'Không tìm thấy tài khoản cần nạp',
          HttpStatus.NOT_FOUND,
        );
      }
      // Nạp vào chính quỹ là thao tác không có nghĩa — chặn như đổi trạng thái quỹ
      if (target.accountNumber === SYSTEM_ACCOUNT_NUMBER) {
        throw new AppException(
          'CANNOT_MODIFY_SYSTEM_ACCOUNT',
          'Không thể nạp vào tài khoản quỹ của ngân hàng',
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }
      // Nạp là tiền vào — chặn như nhận chuyển khoản (FRS UC1)
      if (target.status !== AccountStatus.ACTIVE) {
        throw new AppException(
          'TARGET_ACCOUNT_NOT_ACTIVE',
          'Tài khoản cần nạp không hoạt động',
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }
      if (!fund) {
        throw new AppException(
          'INTERNAL_ERROR',
          'Không tìm thấy tài khoản quỹ',
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }

      // 3. Cập nhật số dư bằng SQL; quỹ được phép âm
      const debitResult = await accountRepo
        .createQueryBuilder()
        .update(Account)
        .set({ balance: () => 'balance - :amount' })
        .where('id = :id', { id: fund.id, amount: dto.amount })
        .returning('balance')
        .execute();
      const newFundBalance = debitResult.raw[0].balance as string;

      const creditResult = await accountRepo
        .createQueryBuilder()
        .update(Account)
        .set({ balance: () => 'balance + :amount' })
        .where('id = :id', { id: target.id, amount: dto.amount })
        .returning('balance')
        .execute();
      const newTargetBalance = creditResult.raw[0].balance as string;

      // 4. Giao dịch DEPOSIT + 2 bút toán cân
      const transaction = txRepo.create({
        type: TransactionType.DEPOSIT,
        status: TransactionStatus.COMPLETED,
        fromAccountId: fund.id,
        toAccountId: target.id,
        amount: dto.amount,
        description: dto.content || null,
        initiatedBy: operator.id,
        completedAt: new Date(),
      });
      await txRepo.save(transaction);

      await this.ledgerPostingService.postTransfer(manager, {
        transactionId: transaction.id,
        fromAccountId: fund.id,
        toAccountId: target.id,
        amount: dto.amount,
        fromBalanceAfter: newFundBalance,
        toBalanceAfter: newTargetBalance,
      });

      // 5. Lưu response vào key để gửi lại trả đúng kết quả cũ
      idempotency.transactionId = transaction.id;
      idempotency.responseCode = HttpStatus.CREATED;
      idempotency.responseBody = {
        transactionId: transaction.id,
        accountNumber: target.accountNumber,
        amount: dto.amount,
        balance: newTargetBalance,
      };
      await idempotencyRepo.save(idempotency);

      await this.auditService.log(manager, {
        actorId: operator.id,
        actorRole: operator.role,
        action: AuditAction.DEPOSIT_COMPLETED,
        targetType: 'transaction',
        targetId: transaction.id,
        metadata: {
          amount: dto.amount,
          accountNumber: target.accountNumber,
          ...(dto.content ? { content: dto.content } : {}),
        },
      });

      return idempotency.responseBody as DepositResult;
    });
  }
}
