import type {
  Notification,
  NotificationData,
  NotificationType,
} from './entities/notification.entity.js';

/** Kênh LISTEN/NOTIFY của PostgreSQL (ADR 009). */
export const NOTIFICATIONS_CHANNEL = 'notifications';

/** Một thông báo trả ra API và stream. Không có user_id: chỉ chủ thông báo nhận được. */
export interface NotificationView {
  id: string;
  type: NotificationType;
  transactionId: string;
  readAt: Date | null;
  createdAt: Date;
  data: NotificationData;
}

/** Số dư mới của một tài khoản sau giao dịch. Chỉ gửi cho chủ tài khoản đó. */
export interface BalanceEventData {
  accountId: string;
  /** Chuỗi numeric(18,2), lấy từ RETURNING balance. */
  balance: string;
  transactionId: string;
}

/** Sự kiện gửi xuống client, tên `event` trùng tên sự kiện SSE trong docs/api.md. */
export type StreamEvent =
  | { event: 'notification'; data: NotificationView }
  | { event: 'balance'; data: BalanceEventData };

/** Payload của pg_notify: sự kiện kèm userId để listener biết gửi tới stream nào. */
export type ChannelMessage = StreamEvent & { userId: string };

/**
 * Sự kiện client nhận qua stream. `resync` không đi qua pg_notify: listener tự phát tới mọi
 * stream sau khi kết nối lại LISTEN, vì NOTIFY gửi trong lúc mất kết nối đã bị mất.
 */
export type ClientEvent =
  | StreamEvent
  | { event: 'resync'; data: Record<string, never> };

/** Kiểm tra payload đọc từ kênh trước khi phát. Payload sai thì listener bỏ qua. */
export function isChannelMessage(value: unknown): value is ChannelMessage {
  if (typeof value !== 'object' || value === null) return false;
  const { userId, event, data } = value as Record<string, unknown>;
  return (
    typeof userId === 'string' &&
    (event === 'notification' || event === 'balance') &&
    typeof data === 'object' &&
    data !== null
  );
}

export function toNotificationView(n: Notification): NotificationView {
  return {
    id: n.id,
    type: n.type,
    transactionId: n.transactionId,
    readAt: n.readAt,
    createdAt: n.createdAt,
    data: n.data,
  };
}
