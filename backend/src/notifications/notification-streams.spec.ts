import { AppException } from '../common/exceptions/app.exception.js';
import type { ClientEvent } from './notification-events.js';
import { NotificationStreams } from './notification-streams.js';
import type { NotificationsConfig } from './notifications.config.js';

describe('NotificationStreams', () => {
  const config = { maxStreamsPerUser: 2 } as NotificationsConfig;
  let streams: NotificationStreams;

  const balance = (userId: string) => ({
    userId,
    event: 'balance' as const,
    data: { accountId: 'acc', balance: '1.00', transactionId: 'tx' },
  });

  /** Mở stream và ghi lại mọi sự kiện nhận được. */
  function subscribe(userId: string) {
    const received: ClientEvent[] = [];
    let completed = false;
    const subscription = streams.open(userId).subscribe({
      next: (e) => received.push(e),
      complete: () => (completed = true),
    });
    return { received, subscription, isCompleted: () => completed };
  }

  beforeEach(() => {
    streams = new NotificationStreams(config);
  });

  it('chỉ phát tới stream của đúng userId, không kèm userId trong sự kiện', () => {
    const a1 = subscribe('a');
    const a2 = subscribe('a');
    const b = subscribe('b');

    streams.dispatch(balance('a'));

    const { userId: _, ...event } = balance('a');
    expect(a1.received).toEqual([event]);
    expect(a2.received).toEqual([event]);
    expect(b.received).toEqual([]);
  });

  it('vượt giới hạn mỗi user thì 429 TOO_MANY_STREAMS, user khác không bị ảnh hưởng', () => {
    subscribe('a');
    subscribe('a');

    let error: unknown;
    try {
      streams.open('a');
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(AppException);
    expect((error as AppException).code).toBe('TOO_MANY_STREAMS');
    expect((error as AppException).getStatus()).toBe(429);

    expect(() => subscribe('b')).not.toThrow();
    expect(streams.count()).toBe(3);
  });

  it('client ngắt thì trả chỗ, mở lại được', () => {
    const first = subscribe('a');
    subscribe('a');

    first.subscription.unsubscribe();

    expect(streams.count()).toBe(1);
    expect(() => subscribe('a')).not.toThrow();
  });

  it('stream đã ngắt không nhận sự kiện nữa', () => {
    const a = subscribe('a');
    a.subscription.unsubscribe();

    streams.dispatch(balance('a'));

    expect(a.received).toEqual([]);
  });

  it('resyncAll() gửi resync tới mọi stream của mọi user', () => {
    const a = subscribe('a');
    const b = subscribe('b');

    streams.resyncAll();

    expect(a.received).toEqual([{ event: 'resync', data: {} }]);
    expect(b.received).toEqual([{ event: 'resync', data: {} }]);
  });

  it('tắt app thì đóng mọi stream và trả hết chỗ', () => {
    const a = subscribe('a');
    const b = subscribe('b');

    streams.onModuleDestroy();

    expect(a.isCompleted()).toBe(true);
    expect(b.isCompleted()).toBe(true);
    expect(streams.count()).toBe(0);
  });
});
