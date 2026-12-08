import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  Notification,
  type NotificationData,
  type NotificationType,
} from './entities/notification.entity.js';
import {
  type BalanceEventData,
  type ChannelMessage,
  NOTIFICATIONS_CHANNEL,
  type NotificationView,
} from './notification-events.js';

/** Thông báo tiền vào cho một người nhận. */
export interface ReceivedNotificationInput {
  userId: string;
  type: NotificationType;
  transactionId: string;
  data: NotificationData;
}

/**
 * Phụ trách: TV3 Nhật. Ghi thông báo và gửi sự kiện cho stream (F13, ADR 009).
 *
 * Mọi hàm nhận manager của transaction đang chạy, giống AuditService.log và OutboxService.enqueue:
 * - Dòng notifications commit hoặc rollback cùng giao dịch tiền.
 * - pg_notify chỉ được PostgreSQL gửi khi transaction commit, rollback thì không gửi.
 * Lỗi thì ném ra để transaction của thao tác rollback.
 */
@Injectable()
export class NotificationsService {
  /**
   * Ghi thông báo vào hộp thông báo của người nhận và gửi sự kiện `notification`.
   * Đã có thông báo cùng (giao dịch, người nhận, loại) thì không ghi, không gửi, trả null.
   */
  async notifyReceived(
    manager: EntityManager,
    input: ReceivedNotificationInput,
  ): Promise<NotificationView | null> {
    const result = await manager
      .createQueryBuilder()
      .insert()
      .into(Notification)
      .values({
        userId: input.userId,
        type: input.type,
        transactionId: input.transactionId,
        // Cast: TypeORM không map được interface vào kiểu insert của cột jsonb
        data: input.data as unknown as object,
      })
      .orIgnore()
      .returning(['id', 'created_at'])
      .execute();

    const rows = result.raw as { id: string; created_at: Date }[];
    if (rows.length === 0) return null;

    const view: NotificationView = {
      id: rows[0].id,
      type: input.type,
      transactionId: input.transactionId,
      readAt: null,
      createdAt: rows[0].created_at,
      data: input.data,
    };
    await this.publish(manager, {
      userId: input.userId,
      event: 'notification',
      data: view,
    });
    return view;
  }

  /** Gửi số dư mới của một tài khoản cho chủ tài khoản. Không ghi vào hộp thông báo. */
  async publishBalance(
    manager: EntityManager,
    userId: string,
    data: BalanceEventData,
  ): Promise<void> {
    await this.publish(manager, { userId, event: 'balance', data });
  }

  /**
   * Payload tối đa 8000 byte. Nội dung đã bị giới hạn bởi độ dài cột (họ tên 100, mô tả 140 ký
   * tự), nên luôn dưới giới hạn, xem test trong notifications.service.spec.ts.
   */
  private async publish(
    manager: EntityManager,
    message: ChannelMessage,
  ): Promise<void> {
    await manager.query(`SELECT pg_notify($1, $2)`, [
      NOTIFICATIONS_CHANNEL,
      JSON.stringify(message),
    ]);
  }
}
