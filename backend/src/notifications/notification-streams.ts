import {
  HttpStatus,
  Inject,
  Injectable,
  type OnModuleDestroy,
} from '@nestjs/common';
import { finalize, type Observable, Subject } from 'rxjs';
import { AppException } from '../common/exceptions/app.exception.js';
import type { ChannelMessage, ClientEvent } from './notification-events.js';
import {
  NOTIFICATIONS_CONFIG,
  type NotificationsConfig,
} from './notifications.config.js';

/**
 * Phụ trách: TV3 Nhật. Các stream SSE đang mở trong process này, theo userId (F13, ADR 009).
 * Listener gọi dispatch() với sự kiện đọc từ kênh NOTIFY, mỗi sự kiện chỉ tới stream của đúng
 * userId. Trạng thái nằm trong bộ nhớ: mỗi bản backend giữ stream của client nối vào nó, và
 * mỗi bản tự LISTEN nên chạy nhiều bản vẫn đúng.
 */
@Injectable()
export class NotificationStreams implements OnModuleDestroy {
  private readonly streams = new Map<string, Set<Subject<ClientEvent>>>();

  constructor(
    @Inject(NOTIFICATIONS_CONFIG)
    private readonly config: NotificationsConfig,
  ) {}

  /**
   * Giữ chỗ một stream cho user, trả về luồng sự kiện của stream đó.
   * Kiểm tra giới hạn ngay lúc gọi, trước khi response bắt đầu, để client nhận được 429 bình
   * thường. Chỗ được trả khi luồng kết thúc: client ngắt (unsubscribe) hoặc server đóng.
   * Caller phải subscribe luồng trả về, nếu không chỗ không bao giờ được trả.
   */
  open(userId: string): Observable<ClientEvent> {
    const userStreams = this.streams.get(userId) ?? new Set();
    if (userStreams.size >= this.config.maxStreamsPerUser) {
      throw new AppException(
        'TOO_MANY_STREAMS',
        `Chỉ được mở tối đa ${this.config.maxStreamsPerUser} kết nối thông báo cùng lúc`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const subject = new Subject<ClientEvent>();
    userStreams.add(subject);
    this.streams.set(userId, userStreams);

    return subject.asObservable().pipe(
      finalize(() => {
        userStreams.delete(subject);
        if (userStreams.size === 0 && this.streams.get(userId) === userStreams) {
          this.streams.delete(userId);
        }
      }),
    );
  }

  /** Phát một sự kiện đọc từ kênh tới mọi stream của userId trong sự kiện. */
  dispatch(message: ChannelMessage): void {
    const { userId, ...event } = message;
    for (const subject of this.streams.get(userId) ?? []) {
      subject.next(event);
    }
  }

  /** Báo mọi stream tải lại dữ liệu, sau khi listener kết nối lại và có thể đã lỡ sự kiện. */
  resyncAll(): void {
    for (const userStreams of this.streams.values()) {
      for (const subject of userStreams) {
        subject.next({ event: 'resync', data: {} });
      }
    }
  }

  /** Số stream đang mở, để log và giám sát. */
  count(): number {
    let total = 0;
    for (const userStreams of this.streams.values()) total += userStreams.size;
    return total;
  }

  /** Đóng mọi stream khi tắt app, để app.close() không phải chờ các response chưa kết thúc. */
  onModuleDestroy(): void {
    // complete() chạy finalize, xóa chính phần tử vừa duyệt: Set, Map cho phép việc này
    for (const userStreams of this.streams.values()) {
      for (const subject of userStreams) subject.complete();
    }
    this.streams.clear();
  }
}
