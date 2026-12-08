import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { buildDataSourceOptions } from '../src/database/typeorm.config.js';
import type { ClientEvent } from '../src/notifications/notification-events.js';
import { NotificationStreams } from '../src/notifications/notification-streams.js';
import {
  loadNotificationsConfig,
  NOTIFICATIONS_CONFIG,
} from '../src/notifications/notifications.config.js';
import {
  LISTEN_APPLICATION_NAME,
  NotificationsListener,
} from '../src/notifications/notifications.listener.js';
import { NotificationsModule } from '../src/notifications/notifications.module.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import { openOwnerDataSource } from './support/owner-data-source.js';

/**
 * F13: listener thật trên DB thật. Sự kiện balance không ghi bảng nào nên commit được, không phải
 * dọn. Mỗi test dùng userId ngẫu nhiên nên không lẫn với sự kiện thật trên DB dev.
 */
describe('NotificationsListener nghe kênh NOTIFY (e2e)', () => {
  let moduleRef: TestingModule;
  let app: DataSource;
  let owner: DataSource;
  let service: NotificationsService;
  let streams: NotificationStreams;
  let listener: NotificationsListener;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          envFilePath: ['.env', '../.env'],
        }),
        TypeOrmModule.forRootAsync({
          useFactory: () => buildDataSourceOptions(),
        }),
        NotificationsModule,
      ],
    })
      // Kết nối lại nhanh để test mất kết nối không phải chờ lâu
      .overrideProvider(NOTIFICATIONS_CONFIG)
      .useValue({
        ...loadNotificationsConfig({}),
        reconnectBaseMs: 100,
        reconnectMaxMs: 200,
      })
      .compile();
    // init() gọi onApplicationBootstrap, listener tự kết nối
    await moduleRef.init();
    app = moduleRef.get(DataSource);
    owner = await openOwnerDataSource();
    service = moduleRef.get(NotificationsService);
    streams = moduleRef.get(NotificationStreams);
    listener = moduleRef.get(NotificationsListener);
    await waitUntil(() => listener.isListening());
  });

  afterAll(async () => {
    await owner.destroy();
    await moduleRef.close();
  });

  /** Chờ tới khi điều kiện đúng, quá 3 giây thì lỗi. */
  async function waitUntil(condition: () => boolean): Promise<void> {
    for (let waited = 0; waited < 3000; waited += 25) {
      if (condition()) return;
      await sleep(25);
    }
    throw new Error('Hết thời gian chờ');
  }

  function subscribe(userId: string) {
    const received: ClientEvent[] = [];
    const subscription = streams
      .open(userId)
      .subscribe((e) => received.push(e));
    return { received, subscription };
  }

  const balanceOf = (transactionId: string) => ({
    accountId: randomUUID(),
    balance: '8500000.00',
    transactionId,
  });

  it('sự kiện commit tới đúng stream của user, user khác không nhận', async () => {
    const userId = randomUUID();
    const mine = subscribe(userId);
    const other = subscribe(randomUUID());
    const data = balanceOf(randomUUID());

    await app.transaction((m) => service.publishBalance(m, userId, data));

    await waitUntil(() => mine.received.length === 1);
    expect(mine.received).toEqual([{ event: 'balance', data }]);
    expect(other.received).toEqual([]);
    mine.subscription.unsubscribe();
    other.subscription.unsubscribe();
  });

  it('transaction rollback thì stream không nhận gì', async () => {
    const userId = randomUUID();
    const mine = subscribe(userId);

    await expect(
      app.transaction(async (m) => {
        await service.publishBalance(m, userId, balanceOf(randomUUID()));
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');

    // Gửi thêm một sự kiện đã commit làm mốc: nhận được nó thì NOTIFY trước đó (nếu có) đã tới
    const marker = balanceOf(randomUUID());
    await app.transaction((m) => service.publishBalance(m, userId, marker));
    await waitUntil(() => mine.received.length >= 1);
    expect(mine.received).toEqual([{ event: 'balance', data: marker }]);
    mine.subscription.unsubscribe();
  });

  it('kết nối LISTEN bị cắt thì tự kết nối lại, gửi resync, rồi nhận sự kiện tiếp', async () => {
    const userId = randomUUID();
    const mine = subscribe(userId);

    const terminated = (await owner.query(
      `SELECT pg_terminate_backend(pid) AS ok FROM pg_stat_activity WHERE application_name = $1`,
      [LISTEN_APPLICATION_NAME],
    )) as { ok: boolean }[];
    expect(terminated).toEqual([{ ok: true }]);

    await waitUntil(() => mine.received.length === 1);
    expect(mine.received).toEqual([{ event: 'resync', data: {} }]);
    expect(listener.isListening()).toBe(true);

    const data = balanceOf(randomUUID());
    await app.transaction((m) => service.publishBalance(m, userId, data));
    await waitUntil(() => mine.received.length === 2);
    expect(mine.received[1]).toEqual({ event: 'balance', data });
    mine.subscription.unsubscribe();
  });
});
