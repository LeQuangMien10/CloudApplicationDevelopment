import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import type { Relation } from 'typeorm';
import type { Transaction } from '../../transactions/entities/transaction.entity.js';
import type { User } from '../../users/entities/user.entity.js';

/** Mã luật, xem docs/phase2/ai.md mục 5. */
export enum FraudRuleCode {
  LARGE_AMOUNT = 'LARGE_AMOUNT',
  HIGH_VELOCITY = 'HIGH_VELOCITY',
  NEW_PAYEE_LARGE = 'NEW_PAYEE_LARGE',
  DRAIN_ACCOUNT = 'DRAIN_ACCOUNT',
  /** Dịch vụ chấm điểm Isolation Forest báo bất thường (làm sau F6) */
  ML_ANOMALY = 'ML_ANOMALY',
}

export enum FraudFlagStatus {
  /** Mới tạo, chờ operator xem */
  OPEN = 'open',
  /** Operator xác nhận là bất thường thật */
  CONFIRMED = 'confirmed',
  /** Operator xác định là bình thường */
  DISMISSED = 'dismissed',
}

/**
 * Phụ trách: TV3 Nhật. Cảnh báo giao dịch bất thường (F6), mỗi luật trúng một dòng.
 * Worker ghi, operator cập nhật status. Xem migration CreateFraudFlags.
 */
@Entity('fraud_flags')
@Unique('uq_fraud_flags_transaction_rule', ['transactionId', 'ruleCode'])
@Check(
  'chk_fraud_flags_rule_code',
  `rule_code IN ('LARGE_AMOUNT', 'HIGH_VELOCITY', 'NEW_PAYEE_LARGE', 'DRAIN_ACCOUNT', 'ML_ANOMALY')`,
)
@Check('chk_fraud_flags_status', `status IN ('open', 'confirmed', 'dismissed')`)
@Check('chk_fraud_flags_score_range', `score BETWEEN 0 AND 100`)
@Check(
  'chk_fraud_flags_review',
  `(status = 'open' AND reviewed_by IS NULL AND reviewed_at IS NULL) OR (status <> 'open' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)`,
)
@Index('idx_fraud_flags_status_created', ['status', 'createdAt'])
export class FraudFlag {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'transaction_id', type: 'uuid' })
  transactionId: string;

  @ManyToOne('Transaction')
  @JoinColumn({
    name: 'transaction_id',
    foreignKeyConstraintName: 'fraud_flags_transaction_id_fkey',
  })
  transaction: Relation<Transaction>;

  @Column({ name: 'rule_code', type: 'varchar', length: 30 })
  ruleCode: FraudRuleCode;

  /** Thang 0 đến 100 cho mọi luật. */
  @Column({ type: 'smallint' })
  score: number;

  @Column({ type: 'varchar', length: 20, default: FraudFlagStatus.OPEN })
  status: FraudFlagStatus;

  /** Operator đã xử lý; null khi còn open. */
  @Column({ name: 'reviewed_by', type: 'uuid', nullable: true })
  reviewedBy: string | null;

  @ManyToOne('User')
  @JoinColumn({
    name: 'reviewed_by',
    foreignKeyConstraintName: 'fraud_flags_reviewed_by_fkey',
  })
  reviewer: Relation<User>;

  @Column({ name: 'reviewed_at', type: 'timestamptz', nullable: true })
  reviewedAt: Date | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
