import { Account } from '../accounts/entities/account.entity.js';
import { AuditLog } from '../audit/entities/audit-log.entity.js';
import { FraudFlag } from '../fraud/entities/fraud-flag.entity.js';
import { Notification } from '../notifications/entities/notification.entity.js';
import { OutboxEvent } from '../outbox/entities/outbox-event.entity.js';
import { ReconciliationReport } from '../reconciliation/entities/reconciliation-report.entity.js';
import { LoginAttempt } from '../auth/entities/login-attempt.entity.js';
import { OtpCode } from '../auth/entities/otp-code.entity.js';
import { IdempotencyKey } from '../transactions/entities/idempotency-key.entity.js';
import { LedgerEntry } from '../transactions/entities/ledger-entry.entity.js';
import { Transaction } from '../transactions/entities/transaction.entity.js';
import { User } from '../users/entities/user.entity.js';

/** Thêm entity mới vào đây. */
export const ENTITIES = [
  User,
  Account,
  Transaction,
  LedgerEntry,
  IdempotencyKey,
  AuditLog,
  OutboxEvent,
  ReconciliationReport,
  LoginAttempt,
  OtpCode,
  FraudFlag,
  Notification,
];
