import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import pg from 'pg';
import {
  DataSource,
  type DataSourceOptions,
  type EntityManager,
} from 'typeorm';
import { buildDataSourceOptions } from '../src/database/typeorm.config.js';
import { NotificationType } from '../src/notifications/entities/notification.entity.js';
import {
  type ChannelMessage,
  NOTIFICATIONS_CHANNEL,
} from '../src/notifications/notification-events.js';
import { NotificationsModule } from '../src/notifications/notifications.module.js';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import {
  createAccount,
  inRollback as runInRollback,
  insertTransaction,
} from './support/fraud-fixtures.js';

/** Đủ lâu để một NOTIFY đã gửi chắc chắn tới listener trên DB local. */
const SETTLE_MS = 300;

/**
 * F13: ghi thông báo và pg_notify bằng bank_app trên DB thật.
 * Thông báo dựng trong transaction rồi rollback, không để lại dữ liệu. Sự kiện balance không ghi
 * bảng nào nên commit được. Listener lọc theo userId ngẫu nhiên của từng test, nên không lẫn với
 * sự kiện thật trên DB dev.
 */
describe('NotificationsService ghi thông báo và pg_notify (e2e)', () => {
  let moduleRef: TestingModule;
  let app: DataSource;
  let service: NotificationsService;
  let listener: pg.Client;
  const received: ChannelMessage[] = [];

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
    }).compile();
    await moduleRef.init();
    app = moduleRef.get(DataSource);
    service = moduleRef.get(NotificationsService);

    // Cùng user bank_app với app
    const { host, port, username, password, database } =
      buildDataSourceOptions() as Extract<
        DataSourceOptions,
        { type: 'postgres' }
      >;
    listener = new pg.Client({
      host,
      port,
      user: username,
      password: password as string,
      database,
    });
    await listener.connect();
    listener.on('notification', (msg) => {
      if (msg.channel === NOTIFICATIONS_CHANNEL && msg.payload) {
        received.push(JSON.parse(msg.payload) as ChannelMessage);
      }
    });
    await listener.query(`LISTEN ${NOTIFICATIONS_CHANNEL}`);
  });

  afterAll(async () => {
    await listener.end();
    await moduleRef.close();
  });

  const inRollback = (fn: (m: EntityManager) => Promise<void>) =>
    runInRollback(app, fn);

  const receivedFor = (userId: string) =>
    received.filter((m) => m.userId === userId);

  /** Chờ tới khi có đủ count sự kiện cho userId, quá 2 giây thì trả những gì đã nhận. */
  async function waitFor(userId: string, count = 1): Promise<ChannelMessage[]> {
    for (let waited = 0; waited < 2000; waited += 50) {
      if (receivedFor(userId).length >= count) break;
      await sleep(50);
    }
    return receivedFor(userId);
  }

  /** Người nhận tiền và giao dịch chuyển tới họ, dựng trong transaction m. */
  async function receiverWithTransfer(m: EntityManager) {
    const from = await createAccount(m);
    const to = await createAccount(m);
    const transactionId = await insertTransaction(m, from, to, '500000.00', '0');
    const [{ user_id: userId }] = (await m.query(
      `SELECT user_id FROM accounts WHERE id = $1`,
      [to],
    )) as { user_id: string }[];
    return { userId, accountId: to, transactionId };
  }

  it('thông báo rollback cùng giao dịch: không còn dòng nào, NOTIFY không được gửi', async () => {
    let userId = '';
    let transactionId = '';

    await inRollback(async (m) => {
      const r = await receiverWithTransfer(m);
      userId = r.userId;
      transactionId = r.transactionId;

      const view = await service.notifyReceived(m, {
        userId,
        type: NotificationType.TRANSFER_RECEIVED,
        transactionId,
        data: {
          accountId: r.accountId,
          amount: '500000.00',
          balanceAfter: '500000.00',
          description: null,
          counterpartyName: 'E2E fraud',
          counterpartyAccountNumber: '990000000001',
        },
      });
      // RETURNING chạy được với orIgnore và quyền của bank_app
      expect(view).toMatchObject({ readAt: null, transactionId });
      expect(view?.id).toEqual(expect.any(String));
      expect(view?.createdAt).toBeInstanceOf(Date);

      // NOTIFY trong transaction chưa commit thì chưa tới listener
      await sleep(SETTLE_MS);
      expect(receivedFor(userId)).toEqual([]);
    });

    await sleep(SETTLE_MS);
    expect(receivedFor(userId)).toEqual([]);
    const rows = (await app.query(
      `SELECT 1 FROM notifications WHERE transaction_id = $1`,
      [transactionId],
    )) as unknown[];
    expect(rows).toHaveLength(0);
  });

  it('ghi lại cùng giao dịch, người nhận, loại thì bỏ qua và trả null', async () => {
    await inRollback(async (m) => {
      const r = await receiverWithTransfer(m);
      const input = {
        userId: r.userId,
        type: NotificationType.DEPOSIT_RECEIVED,
        transactionId: r.transactionId,
        data: {
          accountId: r.accountId,
          amount: '500000.00',
          balanceAfter: '500000.00',
          description: 'Nạp tiền mô phỏng',
        },
      };

      await expect(service.notifyReceived(m, input)).resolves.not.toBeNull();
      await expect(service.notifyReceived(m, input)).resolves.toBeNull();

      const [{ count }] = (await m.query(
        `SELECT count(*)::int AS count FROM notifications WHERE transaction_id = $1`,
        [r.transactionId],
      )) as { count: number }[];
      expect(count).toBe(1);
    });
  });

  it('sự kiện balance chỉ tới listener sau khi commit', async () => {
    const userId = randomUUID();
    const data = {
      accountId: randomUUID(),
      balance: '8500000.00',
      transactionId: randomUUID(),
    };

    await app.transaction(async (m) => {
      await service.publishBalance(m, userId, data);
      await sleep(SETTLE_MS);
      expect(receivedFor(userId)).toEqual([]);
    });

    expect(await waitFor(userId)).toEqual([
      { userId, event: 'balance', data },
    ]);
  });

  it('bank_app không sửa được nội dung, không xóa được thông báo', async () => {
    const attempt = (sql: string) =>
      inRollback(async (m) => {
        const r = await receiverWithTransfer(m);
        await service.notifyReceived(m, {
          userId: r.userId,
          type: NotificationType.DEPOSIT_RECEIVED,
          transactionId: r.transactionId,
          data: {
            accountId: r.accountId,
            amount: '1.00',
            balanceAfter: '1.00',
            description: null,
          },
        });
        await m.query(sql, [r.transactionId]);
      });

    await expect(
      attempt(`UPDATE notifications SET data = '{}' WHERE transaction_id = $1`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      attempt(`DELETE FROM notifications WHERE transaction_id = $1`),
    ).rejects.toThrow(/permission denied/);
    // read_at là cột duy nhất được cập nhật
    await expect(
      attempt(
        `UPDATE notifications SET read_at = now() WHERE transaction_id = $1`,
      ),
    ).resolves.toBeUndefined();
  });
});
