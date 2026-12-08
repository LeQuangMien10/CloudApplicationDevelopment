import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import type pg from 'pg';
import { NOTIFICATIONS_CHANNEL } from './notification-events.js';
import type { NotificationStreams } from './notification-streams.js';
import type { NotificationsConfig } from './notifications.config.js';
import { NotificationsListener } from './notifications.listener.js';

/** pg.Client giả: connect, query, end điều khiển được; phát sự kiện như client thật. */
class FakeClient extends EventEmitter {
  connect = vi.fn(() => Promise.resolve());
  query = vi.fn(() => Promise.resolve());
  end = vi.fn(() => Promise.resolve());

  notify(payload: string, channel = NOTIFICATIONS_CHANNEL) {
    this.emit('notification', { channel, payload, processId: 1 });
  }
}

describe('NotificationsListener', () => {
  const config = {
    reconnectBaseMs: 1000,
    reconnectMaxMs: 4000,
  } as NotificationsConfig;
  const streams = {
    dispatch: vi.fn(),
    resyncAll: vi.fn(),
    count: vi.fn(() => 0),
  };
  let clients: FakeClient[];
  /** Hành vi của các client sẽ tạo tiếp, theo thứ tự. Hết thì client kết nối được. */
  let plans: ('ok' | 'fail')[];
  let listener: NotificationsListener;

  const message = {
    userId: 'user-1',
    event: 'balance',
    data: { accountId: 'acc-1', balance: '1.00', transactionId: 'tx-1' },
  };

  /** Chạy hết các promise đang chờ (connect, query). */
  const flush = () => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    clients = [];
    plans = [];
    listener = new NotificationsListener(
      streams as unknown as NotificationStreams,
      config,
      () => {
        const client = new FakeClient();
        if (plans.shift() === 'fail') {
          client.connect.mockRejectedValue(new Error('ECONNREFUSED'));
        }
        clients.push(client);
        return client as unknown as pg.Client;
      },
    );
  });

  afterEach(async () => {
    await listener.onModuleDestroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('khởi động thì kết nối riêng, LISTEN kênh notifications, phát sự kiện tới stream', async () => {
    listener.onApplicationBootstrap();
    await flush();

    expect(clients).toHaveLength(1);
    expect(clients[0].query).toHaveBeenCalledWith(
      `LISTEN ${NOTIFICATIONS_CHANNEL}`,
    );
    expect(listener.isListening()).toBe(true);

    clients[0].notify(JSON.stringify(message));
    expect(streams.dispatch).toHaveBeenCalledWith(message);
    // Lần đầu không lỡ sự kiện nào nên không resync
    expect(streams.resyncAll).not.toHaveBeenCalled();
  });

  it.each([
    ['không phải JSON', '{oops'],
    ['thiếu userId', JSON.stringify({ event: 'balance', data: {} })],
    ['loại sự kiện lạ', JSON.stringify({ ...message, event: 'resync' })],
  ])('payload %s thì bỏ qua, không làm chết listener', async (_, payload) => {
    listener.onApplicationBootstrap();
    await flush();

    clients[0].notify(payload);
    clients[0].notify(JSON.stringify(message), 'other_channel');

    expect(streams.dispatch).not.toHaveBeenCalled();
    clients[0].notify(JSON.stringify(message));
    expect(streams.dispatch).toHaveBeenCalledTimes(1);
  });

  it('mất kết nối thì kết nối lại có backoff gấp đôi, LISTEN lại được thì resync một lần', async () => {
    listener.onApplicationBootstrap();
    await flush();
    plans = ['fail', 'ok'];

    // Một lần mất kết nối phát cả error lẫn end: chỉ tính một lần
    clients[0].emit('error', new Error('terminating connection'));
    clients[0].emit('end');
    expect(listener.isListening()).toBe(false);
    expect(clients[0].end).toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(999);
    expect(clients).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(clients).toHaveLength(2); // lần 1 sau 1 giây: lỗi
    expect(listener.isListening()).toBe(false);

    await vi.advanceTimersByTimeAsync(1999);
    expect(clients).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(clients).toHaveLength(3); // lần 2 sau 2 giây: được
    expect(listener.isListening()).toBe(true);
    expect(streams.resyncAll).toHaveBeenCalledTimes(1);

    // Sự kiện của kết nối cũ không còn được phát
    clients[0].notify(JSON.stringify(message));
    expect(streams.dispatch).not.toHaveBeenCalled();
    clients[2].notify(JSON.stringify(message));
    expect(streams.dispatch).toHaveBeenCalledTimes(1);
  });

  it('kết nối lại được thì đếm backoff lại từ đầu', async () => {
    listener.onApplicationBootstrap();
    await flush();

    plans = ['ok'];
    clients[0].emit('end');
    await vi.advanceTimersByTimeAsync(1000);
    expect(clients).toHaveLength(2);

    plans = ['ok'];
    clients[1].emit('end');
    await vi.advanceTimersByTimeAsync(1000);
    expect(clients).toHaveLength(3);
  });

  it('DB chưa sẵn sàng lúc khởi động thì không chặn app, thử lại tới khi được rồi resync', async () => {
    plans = ['fail', 'fail', 'fail', 'fail', 'ok'];
    listener.onApplicationBootstrap();
    await flush();
    expect(listener.isListening()).toBe(false);

    // 1 + 2 + 4 + 4 giây: backoff không vượt reconnectMaxMs
    await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000 + 4000);
    expect(clients).toHaveLength(5);
    expect(listener.isListening()).toBe(true);
    expect(streams.resyncAll).toHaveBeenCalledTimes(1);
  });

  it('tắt app thì đóng kết nối và không kết nối lại nữa', async () => {
    listener.onApplicationBootstrap();
    await flush();
    clients[0].emit('end');

    await listener.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(clients).toHaveLength(1);
    expect(listener.isListening()).toBe(false);
  });

  it('tắt app trong lúc đang kết nối thì bỏ kết nối đó', async () => {
    listener.onApplicationBootstrap();
    await listener.onModuleDestroy();
    await flush();

    expect(clients[0].end).toHaveBeenCalled();
    expect(listener.isListening()).toBe(false);
  });
});
