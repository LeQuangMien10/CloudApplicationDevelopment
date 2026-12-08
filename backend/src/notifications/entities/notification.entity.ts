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

/** Loại thông báo. Thêm loại mới phải sửa chk_notifications_type bằng migration. */
export enum NotificationType {
  /** Nhận tiền chuyển khoản từ khách khác */
  TRANSFER_RECEIVED = 'TRANSFER_RECEIVED',
  /** Operator nạp tiền từ tài khoản quỹ */
  DEPOSIT_RECEIVED = 'DEPOSIT_RECEIVED',
}

/**
 * Nội dung hiển thị của thông báo. Chỉ có thông tin của tài khoản người nhận thông báo:
 * balanceAfter là số dư của chính họ. Bên kia chỉ có họ tên và số tài khoản, giống lịch sử
 * giao dịch. Tiền là chuỗi numeric(18,2), không đổi sang number.
 */
export interface NotificationData {
  accountId: string;
  amount: string;
  balanceAfter: string;
  description: string | null;
  /** Chỉ có ở TRANSFER_RECEIVED. Nạp tiền không lộ tên operator. */
  counterpartyName?: string;
  counterpartyAccountNumber?: string;
}

/**
 * Phụ trách: TV3 Nhật. Hộp thông báo tiền vào (F13, ADR 009).
 * Chuyển khoản và nạp tiền ghi trong cùng transaction, user chỉ cập nhật read_at.
 * Xem migration CreateNotifications.
 */
@Entity('notifications')
@Unique('uq_notifications_transaction_user_type', [
  'transactionId',
  'userId',
  'type',
])
@Check(
  'chk_notifications_type',
  `type IN ('TRANSFER_RECEIVED', 'DEPOSIT_RECEIVED')`,
)
@Index('idx_notifications_user_created', ['userId', 'createdAt'])
@Index('idx_notifications_user_unread', ['userId'], {
  where: `read_at IS NULL`,
})
export class Notification {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @ManyToOne('User')
  @JoinColumn({
    name: 'user_id',
    foreignKeyConstraintName: 'notifications_user_id_fkey',
  })
  user: Relation<User>;

  @Column({ type: 'varchar', length: 30 })
  type: NotificationType;

  @Column({ name: 'transaction_id', type: 'uuid' })
  transactionId: string;

  @ManyToOne('Transaction')
  @JoinColumn({
    name: 'transaction_id',
    foreignKeyConstraintName: 'notifications_transaction_id_fkey',
  })
  transaction: Relation<Transaction>;

  @Column({ type: 'jsonb' })
  data: NotificationData;

  /** null khi chưa đọc. Cột duy nhất banking_app được UPDATE. */
  @Column({ name: 'read_at', type: 'timestamptz', nullable: true })
  readAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
