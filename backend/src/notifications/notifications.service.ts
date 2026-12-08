import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { EntityManager, Repository } from 'typeorm';
import { AppException } from '../common/exceptions/app.exception.js';
import type {
  NotificationPageResponse,
  ReadAllNotificationsResponse,
} from './dto/notification.response.js';
import type { ListNotificationsQuery } from './dto/list-notifications.query.js';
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
  toNotificationView,
} from './notification-events.js';

/** Thông báo tiền vào cho một người nhận. */
export interface ReceivedNotificationInput {
  userId: string;
  type: NotificationType;
  transactionId: string;
  data: NotificationData;
}

/**
 * Phụ trách: TV3 Nhật. Hộp thông báo và sự kiện cho stream (F13, ADR 009).
 *
 * Hàm ghi (notifyReceived, publishBalance) nhận manager của transaction đang chạy, giống
 * AuditService.log và OutboxService.enqueue:
 * - Dòng notifications commit hoặc rollback cùng giao dịch tiền.
 * - pg_notify chỉ được PostgreSQL gửi khi transaction commit, rollback thì không gửi.
 * Lỗi thì ném ra để transaction của thao tác rollback.
 *
 * Hàm đọc và đánh dấu đã đọc luôn lọc theo userId: thông báo của người khác coi như không tồn tại.
 */
@Injectable()
export class NotificationsService {
  constructor(
    @InjectRepository(Notification)
    private readonly notifications: Repository<Notification>,
  ) {}

  /** Hộp thông báo của user, mới nhất trước, kèm tổng số chưa đọc cho badge. */
  async list(
    userId: string,
    query: ListNotificationsQuery,
  ): Promise<NotificationPageResponse> {
    const filtered = this.notifications
      .createQueryBuilder('n')
      .where('n.userId = :userId', { userId });
    if (query.unreadOnly) filtered.andWhere('n.readAt IS NULL');

    const [rows, total] = await filtered
      .orderBy('n.createdAt', 'DESC')
      .addOrderBy('n.id', 'DESC')
      .skip((query.page - 1) * query.limit)
      .take(query.limit)
      .getManyAndCount();
    const unreadCount = query.unreadOnly
      ? total
      : await this.notifications
          .createQueryBuilder('n')
          .where('n.userId = :userId AND n.readAt IS NULL', { userId })
          .getCount();

    return {
      notifications: rows.map(toNotificationView),
      total,
      unreadCount,
      page: query.page,
      limit: query.limit,
    };
  }

  /**
   * Đánh dấu một thông báo đã đọc. Đã đọc thì giữ nguyên readAt cũ.
   * UPDATE đúng cột read_at, không dùng save(): banking_app chỉ có quyền UPDATE cột này.
   */
  async markRead(userId: string, id: string): Promise<NotificationView> {
    await this.notifications
      .createQueryBuilder()
      .update(Notification)
      .set({ readAt: () => 'now()' })
      .where('id = :id AND user_id = :userId AND read_at IS NULL', {
        id,
        userId,
      })
      .execute();

    const notification = await this.notifications.findOneBy({ id, userId });
    if (!notification) {
      throw new AppException(
        'NOTIFICATION_NOT_FOUND',
        'Thông báo không tồn tại',
        HttpStatus.NOT_FOUND,
      );
    }
    return toNotificationView(notification);
  }

  /** Đánh dấu mọi thông báo chưa đọc của user. */
  async markAllRead(userId: string): Promise<ReadAllNotificationsResponse> {
    const result = await this.notifications
      .createQueryBuilder()
      .update(Notification)
      .set({ readAt: () => 'now()' })
      .where('user_id = :userId AND read_at IS NULL', { userId })
      .execute();
    return { updated: result.affected ?? 0 };
  }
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
