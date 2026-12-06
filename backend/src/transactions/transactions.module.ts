// trasactions.module.ts
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import { AccountsModule } from '../accounts/accounts.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { OutboxModule } from '../outbox/outbox.module.js';
import { RATE_LIMIT_TRACKS } from '../common/throttling/rate-limits.js';

import { IdempotencyKey } from './entities/idempotency-key.entity.js';
import { LedgerEntry } from './entities/ledger-entry.entity.js';
import { Account } from '../accounts/entities/account.entity.js';
import { Transaction } from './entities/transaction.entity.js';

import { TransactionsController } from './transactions.controller.js';
import { TransactionsService } from './transactions.service.js';
import { LedgerPostingService } from './services/ledger-posting.service.js';
import { OperatorDepositController } from './operator-deposit.controller.js';
import { DepositService } from './deposit.service.js';


@Module({
  imports: [
    TypeOrmModule.forFeature([Transaction, LedgerEntry, IdempotencyKey, Account]),
    AccountsModule,
    AuditModule,
    OutboxModule,
    // F9: rate limit chuyển khoản theo user, ngưỡng chỉnh qua env
    ThrottlerModule.forRoot([RATE_LIMIT_TRACKS.transferUser]),
  ],
  controllers: [TransactionsController, OperatorDepositController],
  providers: [TransactionsService, LedgerPostingService, DepositService],
})
export class TransactionsModule {}
