import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { NotificationType } from '../src/notifications/entities/notification.entity.js';
import { NotificationStreams } from '../src/notifications/notification-streams.js';
import {
  loadNotificationsConfig,
  NOTIFICATIONS_CONFIG,
} from '../src/notifications/notifications.config.js';
import { NotificationsListener } from '../src/notifications/notifications.listener.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import { openOwnerDataSource } from './support/owner-data-source.js';

/** Một khối sự kiện SSE đã tách dòng. */
interface SseMessage {
  event?: string;
  data?: string;
  comment?: string;
}

/**
 * F13: GET /api/notifications/stream qua HTTP thật (app.listen), đọc bằng fetch như frontend.
 * Khách tạo bằng owner, giao dịch failed không có sổ cái; tất cả được xóa sau khi chạy.
 */
describe('Stream thông báo SSE (F13, e2e)', () => {
  let app: INestApplication;
  let owner: DataSource;
  let dataSource: DataSource;
  let jwt: JwtService;
  let service: NotificationsService;
  let streams: NotificationStreams;
  let baseUrl: string;
  const DESCRIPTION = 'E2E notifications stream';
  const userIds: string[] = [];
  /** Stream đang mở, đóng hết sau mỗi test */
  const opened: { close: () => void }[] = [];
  let alice: { id: string; accountId: string; token: string };
  let bob: { id: string; accountId: string; token: string };

  async function createCustomer(name: string) {
    const [{ id }] = (await owner.query(
      `INSERT INTO users (full_name, email, password_hash) VALUES ($1, $2, 'x') RETURNING id`,
      [name, `e2e-stream-${randomUUID()}@test.local`],
    )) as { id: string }[];
    const number = `97${String(Math.floor(Math.random() * 1e10)).padStart(10, '0')}`;
    const [{ id: accountId }] = (await owner.query(
      `INSERT INTO accounts (user_id, account_number) VALUES ($1, $2) RETURNING id`,
      [id, number],
    )) as { id: string }[];
    userIds.push(id);
    const token = await jwt.signAsync({ sub: id, role: 'customer' });
    return { id, accountId, token };
  }

  /** Mở stream bằng fetch, gom các khối sự kiện vào events tới khi stream kết thúc. */
  async function openStream(token?: string) {
    const controller = new AbortController();
    const res = await fetch(`${baseUrl}/api/notifications/stream`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: controller.signal,
    });
    const events: SseMessage[] = [];
    let ended = false;
    const close = () => controller.abort();
    opened.push({ close });

    if (res.ok && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      void (async () => {
        let buffer = '';
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            for (let i; (i = buffer.indexOf('\n\n')) >= 0; ) {
              events.push(parseBlock(buffer.slice(0, i)));
              buffer = buffer.slice(i + 2);
            }
          }
        } catch {
          // Client tự ngắt (abort)
        }
        ended = true;
      })();
    }
    return { res, events, close, isEnded: () => ended };
  }

  function parseBlock(block: string): SseMessage {
    const message: SseMessage = {};
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) message.comment = line.slice(1).trim();
      else if (line.startsWith('event: ')) message.event = line.slice(7);
      else if (line.startsWith('data: ')) message.data = line.slice(6);
    }
    return message;
  }

  /** Các sự kiện có tên (bỏ heartbeat), data đã parse JSON. */
  const named = (events: SseMessage[]) =>
    events
      .filter((e) => e.event)
      .map((e) => ({ event: e.event, data: JSON.parse(e.data ?? 'null') }));

  async function waitUntil(condition: () => boolean, ms = 3000) {
    for (let waited = 0; waited < ms; waited += 25) {
      if (condition()) return;
      await sleep(25);
    }
    throw new Error('Hết thời gian chờ');
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(NOTIFICATIONS_CONFIG)
      .useValue({
        ...loadNotificationsConfig({}),
        maxStreamsPerUser: 2,
        heartbeatMs: 200,
      })
      .compile();
    app = moduleFixture.createNestApplication();
    setupApp(app);
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;

    owner = await openOwnerDataSource();
    dataSource = app.get(DataSource);
    jwt = app.get(JwtService);
    service = app.get(NotificationsService);
    streams = app.get(NotificationStreams);
    const listener = app.get(NotificationsListener);
    await waitUntil(() => listener.isListening());

    alice = await createCustomer('Alice Stream');
    bob = await createCustomer('Bob Stream');
  });

  afterEach(async () => {
    for (const stream of opened.splice(0)) stream.close();
    // Server nhận ra client ngắt thì trả chỗ
    await waitUntil(() => streams.count() === 0);
  });

  afterAll(async () => {
    await owner.query(
      `DELETE FROM notifications WHERE user_id = ANY($1::uuid[])`,
      [userIds],
    );
    await owner.query(`DELETE FROM transactions WHERE description = $1`, [
      DESCRIPTION,
    ]);
    await owner.query(`DELETE FROM accounts WHERE user_id = ANY($1::uuid[])`, [
      userIds,
    ]);
    await owner.query(`DELETE FROM users WHERE id = ANY($1::uuid[])`, [
      userIds,
    ]);
    await owner.destroy();
    await app.close();
  });

  it('1. không có token thì 401 JSON, không mở stream', async () => {
    const { res } = await openStream();
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    expect(streams.count()).toBe(0);
  });

  it('2. mở được stream: text/event-stream, không cho proxy buffer, có heartbeat', async () => {
    const stream = await openStream(alice.token);

    expect(stream.res.status).toBe(200);
    expect(stream.res.headers.get('content-type')).toMatch(
      /^text\/event-stream/,
    );
    expect(stream.res.headers.get('x-accel-buffering')).toBe('no');
    await waitUntil(() => stream.events.some((e) => e.comment === 'ping'));
  });

  it('3. sự kiện commit tới đúng người, người khác không nhận', async () => {
    const mine = await openStream(alice.token);
    const other = await openStream(bob.token);
    const data = {
      accountId: alice.accountId,
      balance: '8500000.00',
      transactionId: randomUUID(),
    };

    await dataSource.transaction((m) =>
      service.publishBalance(m, alice.id, data),
    );

    await waitUntil(() => named(mine.events).length === 1);
    expect(named(mine.events)).toEqual([{ event: 'balance', data }]);
    // Cho bob thêm thời gian, vẫn chỉ có heartbeat
    await sleep(300);
    expect(named(other.events)).toEqual([]);
  });

  it('4. sự kiện notification cùng dạng một phần tử của GET /api/notifications', async () => {
    const stream = await openStream(alice.token);
    const [{ id: transactionId }] = (await owner.query(
      `INSERT INTO transactions (type, status, from_account_id, to_account_id, amount, description, failure_reason)
       VALUES ('transfer', 'failed', $1, $2, 500000.00, $3, 'INSUFFICIENT_FUNDS') RETURNING id`,
      [bob.accountId, alice.accountId, DESCRIPTION],
    )) as { id: string }[];

    await dataSource.transaction((m) =>
      service.notifyReceived(m, {
        userId: alice.id,
        type: NotificationType.TRANSFER_RECEIVED,
        transactionId,
        data: {
          accountId: alice.accountId,
          amount: '500000.00',
          balanceAfter: '500000.00',
          description: 'Trả tiền ăn trưa',
          counterpartyName: 'Bob Stream',
          counterpartyAccountNumber: '970000000002',
        },
      }),
    );

    await waitUntil(() => named(stream.events).length === 1);
    const res = await fetch(`${baseUrl}/api/notifications?limit=1`, {
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    const { notifications } = (await res.json()) as {
      notifications: unknown[];
    };
    expect(named(stream.events)).toEqual([
      { event: 'notification', data: notifications[0] },
    ]);
  });

  it('5. vượt số stream cho phép thì 429 JSON TOO_MANY_STREAMS; đóng một stream thì mở lại được', async () => {
    const first = await openStream(alice.token);
    await openStream(alice.token);

    const third = await openStream(alice.token);
    expect(third.res.status).toBe(429);
    expect(await third.res.json()).toMatchObject({ code: 'TOO_MANY_STREAMS' });
    // Người khác không bị ảnh hưởng
    expect((await openStream(bob.token)).res.status).toBe(200);

    first.close();
    await waitUntil(() => streams.count() === 2);
    expect((await openStream(alice.token)).res.status).toBe(200);
  });

  it('6. token tới exp thì server đóng stream và trả chỗ', async () => {
    const shortLived = await jwt.signAsync(
      { sub: alice.id, role: 'customer' },
      { expiresIn: 2 },
    );
    const stream = await openStream(shortLived);
    expect(stream.res.status).toBe(200);
    expect(stream.isEnded()).toBe(false);

    await waitUntil(() => stream.isEnded(), 4000);
    expect(streams.count()).toBe(0);
  }, 10_000);
});
