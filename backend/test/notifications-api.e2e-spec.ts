import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { openOwnerDataSource } from './support/owner-data-source.js';

/**
 * F13: API hộp thông báo. Dữ liệu dựng bằng owner trên hai khách riêng của file test, không đụng
 * khách seed (read-all sẽ đánh dấu mọi thông báo của user). Giao dịch là failed nên không có sổ
 * cái, đối soát F7 không bị ảnh hưởng. Tất cả được xóa sau khi chạy.
 */
describe('API hộp thông báo (F13, e2e)', () => {
  let app: INestApplication<App>;
  let owner: DataSource;
  const DESCRIPTION = 'E2E notifications API';
  const tokens: Record<'alice' | 'bob' | 'operator', string> = {
    alice: '',
    bob: '',
    operator: '',
  };
  const userIds: string[] = [];
  let transactionIds: string[];
  /** Thông báo của alice, mới nhất trước: [chuyển khoản, nạp tiền, đã đọc] */
  let aliceIds: string[];
  let bobId: string;
  let aliceAccountId: string;

  const api = () => request(app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const list = (token: string, query = '') =>
    api().get(`/api/notifications${query}`).set(auth(token));

  /** Khách và tài khoản tạo thẳng bằng owner, trả [userId, accountId]. */
  async function createCustomer(name: string): Promise<[string, string]> {
    const [{ id: userId }] = (await owner.query(
      `INSERT INTO users (full_name, email, password_hash) VALUES ($1, $2, 'x') RETURNING id`,
      [name, `e2e-noti-${randomUUID()}@test.local`],
    )) as { id: string }[];
    const number = `98${String(Math.floor(Math.random() * 1e10)).padStart(10, '0')}`;
    const [{ id: accountId }] = (await owner.query(
      `INSERT INTO accounts (user_id, account_number) VALUES ($1, $2) RETURNING id`,
      [userId, number],
    )) as { id: string }[];
    userIds.push(userId);
    return [userId, accountId];
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    setupApp(app);
    await app.init();
    owner = await openOwnerDataSource();
    const jwt = app.get(JwtService);

    const [aliceId, aliceAccount] = await createCustomer('Alice E2E');
    const [bobUserId, bobAccount] = await createCustomer('Bob E2E');
    aliceAccountId = aliceAccount;
    tokens.alice = await jwt.signAsync({ sub: aliceId, role: 'customer' });
    tokens.bob = await jwt.signAsync({ sub: bobUserId, role: 'customer' });
    const [operator] = (await owner.query(
      `SELECT id FROM users WHERE email = 'operator@bank.local'`,
    )) as { id: string }[];
    tokens.operator = await jwt.signAsync({
      sub: operator.id,
      role: 'operator',
    });

    transactionIds = (
      (await owner.query(
        `INSERT INTO transactions (type, status, from_account_id, to_account_id, amount, description, failure_reason)
         VALUES ('transfer', 'failed', $1, $2, 500000.00, $3, 'INSUFFICIENT_FUNDS'),
                ('transfer', 'failed', $2, $1, 1000.00, $3, 'INSUFFICIENT_FUNDS')
         RETURNING id`,
        [bobAccount, aliceAccount, DESCRIPTION],
      )) as { id: string }[]
    ).map((r) => r.id);

    const transferData = {
      accountId: aliceAccount,
      amount: '500000.00',
      balanceAfter: '500000.00',
      description: 'Trả tiền ăn trưa',
      counterpartyName: 'Bob E2E',
      counterpartyAccountNumber: '980000000002',
    };
    const depositData = {
      accountId: aliceAccount,
      amount: '2000000.00',
      balanceAfter: '2000000.00',
      description: 'Nạp tiền mô phỏng',
    };
    // created_at khác nhau để thứ tự "mới nhất trước" cố định
    aliceIds = (
      (await owner.query(
        `INSERT INTO notifications (user_id, type, transaction_id, data, read_at, created_at)
         VALUES ($1, 'TRANSFER_RECEIVED', $2, $3, NULL, now()),
                ($1, 'DEPOSIT_RECEIVED', $2, $4, NULL, now() - interval '1 minute'),
                ($1, 'TRANSFER_RECEIVED', $5, $4, now() - interval '1 hour', now() - interval '2 hours')
         RETURNING id`,
        [
          aliceId,
          transactionIds[0],
          JSON.stringify(transferData),
          JSON.stringify(depositData),
          transactionIds[1],
        ],
      )) as { id: string }[]
    ).map((r) => r.id);
    [{ id: bobId }] = (await owner.query(
      `INSERT INTO notifications (user_id, type, transaction_id, data)
       VALUES ($1, 'TRANSFER_RECEIVED', $2, $3) RETURNING id`,
      [bobUserId, transactionIds[1], JSON.stringify(depositData)],
    )) as { id: string }[];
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

  describe('GET /api/notifications', () => {
    it('1. không có token thì 401', async () => {
      await api().get('/api/notifications').expect(401);
    });

    it('2. chỉ trả thông báo của mình, mới nhất trước, đúng các trường, kèm unreadCount', async () => {
      const res = await list(tokens.alice).expect(200);

      expect(res.body).toMatchObject({
        total: 3,
        unreadCount: 2,
        page: 1,
        limit: 20,
      });
      expect(res.body.notifications.map((n: { id: string }) => n.id)).toEqual(
        aliceIds,
      );
      expect(res.body.notifications[0]).toEqual({
        id: aliceIds[0],
        type: 'TRANSFER_RECEIVED',
        transactionId: transactionIds[0],
        readAt: null,
        createdAt: expect.any(String),
        data: {
          accountId: aliceAccountId,
          amount: '500000.00',
          balanceAfter: '500000.00',
          description: 'Trả tiền ăn trưa',
          counterpartyName: 'Bob E2E',
          counterpartyAccountNumber: '980000000002',
        },
      });
      expect(res.body.notifications[2].readAt).toEqual(expect.any(String));
    });

    it('3. unreadOnly=true chỉ lấy chưa đọc; phân trang không đổi unreadCount', async () => {
      const unread = await list(tokens.alice, '?unreadOnly=true').expect(200);
      expect(unread.body).toMatchObject({ total: 2, unreadCount: 2 });
      expect(
        unread.body.notifications.map((n: { id: string }) => n.id),
      ).toEqual(aliceIds.slice(0, 2));

      const page2 = await list(tokens.alice, '?page=2&limit=1').expect(200);
      expect(page2.body).toMatchObject({ total: 3, unreadCount: 2, page: 2 });
      expect(page2.body.notifications.map((n: { id: string }) => n.id)).toEqual(
        [aliceIds[1]],
      );
    });

    it('4. query sai thì 400 VALIDATION_ERROR', async () => {
      const res = await list(tokens.alice, '?unreadOnly=1').expect(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
      await list(tokens.alice, '?limit=51').expect(400);
    });

    it('5. staff không có thông báo nào: danh sách rỗng', async () => {
      const res = await list(tokens.operator).expect(200);
      expect(res.body).toMatchObject({ notifications: [], total: 0 });
    });
  });

  describe('PATCH /api/notifications/:id/read', () => {
    const markRead = (token: string, id: string) =>
      api().patch(`/api/notifications/${id}/read`).set(auth(token));

    it('6. thông báo của người khác hoặc không tồn tại thì 404, không bị đánh dấu', async () => {
      const res = await markRead(tokens.alice, bobId).expect(404);
      expect(res.body.code).toBe('NOTIFICATION_NOT_FOUND');
      await markRead(tokens.alice, randomUUID()).expect(404);

      const [bob] = (await owner.query(
        `SELECT read_at FROM notifications WHERE id = $1`,
        [bobId],
      )) as { read_at: Date | null }[];
      expect(bob.read_at).toBeNull();
    });

    it('7. id không phải uuid thì 400', async () => {
      await markRead(tokens.alice, 'abc').expect(400);
    });

    it('8. đánh dấu đã đọc, gọi lần hai giữ nguyên readAt cũ', async () => {
      const first = await markRead(tokens.alice, aliceIds[1]).expect(200);
      expect(first.body).toMatchObject({
        id: aliceIds[1],
        type: 'DEPOSIT_RECEIVED',
        readAt: expect.any(String),
      });

      const second = await markRead(tokens.alice, aliceIds[1]).expect(200);
      expect(second.body.readAt).toBe(first.body.readAt);

      const res = await list(tokens.alice).expect(200);
      expect(res.body.unreadCount).toBe(1);
    });
  });

  describe('POST /api/notifications/read-all', () => {
    const readAll = (token: string) =>
      api().post('/api/notifications/read-all').set(auth(token));

    it('9. đánh dấu mọi thông báo chưa đọc của mình, không đụng của người khác', async () => {
      const res = await readAll(tokens.alice).expect(200);
      expect(res.body).toEqual({ updated: 1 });

      expect((await list(tokens.alice).expect(200)).body.unreadCount).toBe(0);
      expect((await list(tokens.bob).expect(200)).body.unreadCount).toBe(1);

      // Không còn gì để đánh dấu
      expect((await readAll(tokens.alice).expect(200)).body).toEqual({
        updated: 0,
      });
    });
  });
});
