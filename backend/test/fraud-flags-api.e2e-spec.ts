import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { setTimeout as sleep } from 'node:timers/promises';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { Account } from '../src/accounts/entities/account.entity.js';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { User } from '../src/users/entities/user.entity.js';
import { openOwnerDataSource } from './support/owner-data-source.js';

// Cần PostgreSQL đã migration và seed: docker compose up -d db && npm run seed
describe('API cảnh báo bất thường cho operator (F6, e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let owner: DataSource;
  const tokens: Record<string, string> = {};
  let operator: User;
  let an: Account;
  let binh: Account;
  /** Cảnh báo do file test này tạo, mới nhất trước: [open, confirmed, dismissed] */
  let flagIds: string[];
  let transactionIds: string[];
  /** Số cảnh báo đã có sẵn trong DB theo trạng thái, trước khi test chèn */
  let baseline: Record<string, number>;

  const DESCRIPTION = 'E2E fraud flags API';
  const api = () => request(app.getHttpServer());
  const list = (token: string, query = '') =>
    api()
      .get(`/api/operator/fraud-flags${query}`)
      .set('Authorization', `Bearer ${token}`);

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    setupApp(app);
    await app.init();
    dataSource = app.get(DataSource);
    owner = await openOwnerDataSource();

    const jwt = app.get(JwtService);
    const users = dataSource.getRepository(User);
    for (const [name, email] of [
      ['admin', 'admin@bank.local'],
      ['auditor', 'auditor@bank.local'],
      ['operator', 'operator@bank.local'],
      ['customer', 'an@example.com'],
    ]) {
      const user = await users.findOneByOrFail({ email });
      tokens[name] = await jwt.signAsync({ sub: user.id, role: user.role });
      if (name === 'operator') operator = user;
    }
    const accounts = dataSource.getRepository(Account);
    an = await accounts.findOneByOrFail({ accountNumber: '100000000001' });
    binh = await accounts.findOneByOrFail({ accountNumber: '100000000002' });

    baseline = Object.fromEntries(
      (
        (await owner.query(
          `SELECT status, count(*)::int AS n FROM fraud_flags GROUP BY status`,
        )) as { status: string; n: number }[]
      ).map((r) => [r.status, r.n]),
    );

    // Giao dịch failed: không có sổ cái, không đổi số dư, đối soát F7 không bị ảnh hưởng
    transactionIds = (
      (await owner.query(
        `INSERT INTO transactions (type, status, from_account_id, to_account_id, amount, description, failure_reason)
         VALUES ('transfer', 'failed', $1, $2, 25000000.00, $3, 'INSUFFICIENT_FUNDS'),
                ('transfer', 'failed', $2, $1, 1500000.50, $3, 'INSUFFICIENT_FUNDS')
         RETURNING id`,
        [an.id, binh.id, DESCRIPTION],
      )) as { id: string }[]
    ).map((r) => r.id);

    // created_at ở tương lai để luôn nằm đầu danh sách "mới nhất trước"
    flagIds = (
      (await owner.query(
        `INSERT INTO fraud_flags (transaction_id, rule_code, score, status, reviewed_by, reviewed_at, note, created_at)
         VALUES ($1, 'LARGE_AMOUNT', 60, 'open', NULL, NULL, NULL, now() + interval '3 days'),
                ($1, 'HIGH_VELOCITY', 50, 'confirmed', $3, now(), 'Đã gọi xác minh', now() + interval '2 days'),
                ($2, 'DRAIN_ACCOUNT', 80, 'dismissed', $3, now(), 'Khách chuyển tiền nhà', now() + interval '1 day')
         RETURNING id`,
        [transactionIds[0], transactionIds[1], operator.id],
      )) as { id: string }[]
    ).map((r) => r.id);
  });

  afterAll(async () => {
    await owner.query(
      `DELETE FROM fraud_flags WHERE transaction_id = ANY($1::uuid[])`,
      [transactionIds],
    );
    await owner.query(`DELETE FROM transactions WHERE description = $1`, [
      DESCRIPTION,
    ]);
    await owner.destroy();
    await app.close();
  });

  describe('GET /api/operator/fraud-flags', () => {
    it('1. không có token thì 401, customer thì 403', async () => {
      await api().get('/api/operator/fraud-flags').expect(401);
      const res = await list(tokens.customer).expect(403);
      expect(res.body.code).toBe('FORBIDDEN');
    });

    it.each(['operator', 'auditor', 'admin'])(
      '2. %s xem được danh sách',
      async (role) => {
        const res = await list(tokens[role]).expect(200);
        expect(res.body).toMatchObject({ page: 1, limit: 20 });
        expect(
          res.body.items.slice(0, 3).map((f: { id: string }) => f.id),
        ).toEqual(flagIds);
      },
    );

    it('3. mỗi cảnh báo có đúng các trường cần, kèm tóm tắt giao dịch, không có số dư, email', async () => {
      const res = await list(tokens.operator, '?limit=3').expect(200);
      const [open, confirmed] = res.body.items;

      expect(open).toEqual({
        id: flagIds[0],
        ruleCode: 'LARGE_AMOUNT',
        score: 60,
        status: 'open',
        createdAt: expect.any(String),
        transaction: {
          id: transactionIds[0],
          amount: '25000000.00',
          createdAt: expect.any(String),
          from: { id: an.id, accountNumber: '100000000001' },
          to: { id: binh.id, accountNumber: '100000000002' },
        },
        reviewedBy: null,
        reviewedAt: null,
        note: null,
      });
      expect(confirmed).toMatchObject({
        status: 'confirmed',
        reviewedBy: { id: operator.id, fullName: operator.fullName },
        reviewedAt: expect.any(String),
        note: 'Đã gọi xác minh',
      });
      expect(Object.keys(confirmed.reviewedBy)).toEqual(['id', 'fullName']);
      const body = JSON.stringify(res.body);
      expect(body).not.toMatch(/balance|email|passwordHash/i);
    });

    it.each([
      ['open', 0],
      ['confirmed', 1],
      ['dismissed', 2],
    ] as const)(
      '4. lọc status=%s chỉ trả cảnh báo đúng trạng thái, total đúng',
      async (status, index) => {
        const res = await list(tokens.auditor, `?status=${status}`).expect(200);
        expect(res.body.total).toBe((baseline[status] ?? 0) + 1);
        expect(res.body.items[0].id).toBe(flagIds[index]);
        expect(
          res.body.items.every((f: { status: string }) => f.status === status),
        ).toBe(true);
      },
    );

    it('5. phân trang theo page, limit, mới nhất trước', async () => {
      const first = await list(tokens.operator, '?page=1&limit=2').expect(200);
      const second = await list(tokens.operator, '?page=2&limit=2').expect(200);
      const total =
        Object.values(baseline).reduce((a, b) => a + b, 0) + flagIds.length;

      expect(first.body).toMatchObject({ page: 1, limit: 2, total });
      expect(first.body.items.map((f: { id: string }) => f.id)).toEqual(
        flagIds.slice(0, 2),
      );
      expect(second.body).toMatchObject({ page: 2, limit: 2, total });
      expect(second.body.items[0].id).toBe(flagIds[2]);
    });

    it('15. sort=score: điểm cao trước, cùng điểm thì mới nhất trước, lọc status vẫn đúng', async () => {
      type Item = {
        id: string;
        score: number;
        createdAt: string;
        status: string;
      };
      const items: Item[] = [];
      for (let page = 1; ; page++) {
        const res = await list(
          tokens.operator,
          `?sort=score&limit=100&page=${page}`,
        ).expect(200);
        items.push(...(res.body.items as Item[]));
        if (items.length >= res.body.total) break;
      }
      for (let i = 1; i < items.length; i++) {
        const [prev, cur] = [items[i - 1], items[i]];
        expect(prev.score).toBeGreaterThanOrEqual(cur.score);
        if (prev.score === cur.score) {
          expect(Date.parse(prev.createdAt)).toBeGreaterThanOrEqual(
            Date.parse(cur.createdAt),
          );
        }
      }
      // 3 cảnh báo của file này: DRAIN 80, LARGE 60, HIGH 50
      const ours = items.filter((f) => flagIds.includes(f.id)).map((f) => f.id);
      expect(ours).toEqual([flagIds[2], flagIds[0], flagIds[1]]);

      const open = await list(
        tokens.operator,
        '?sort=score&status=open&limit=100',
      ).expect(200);
      expect(open.body.items.every((f: Item) => f.status === 'open')).toBe(
        true,
      );
    });

    it.each([
      '?status=closed',
      '?page=0',
      '?limit=0',
      '?limit=101',
      '?page=abc',
      '?sort=oldest',
    ])('6. tham số sai (%s) thì 400 VALIDATION_ERROR', async (query) => {
      const res = await list(tokens.operator, query).expect(400);
      expect(res.body.code).toBe('VALIDATION_ERROR');
    });
  });

  describe('GET /api/operator/fraud-flags/stats', () => {
    const stats = (token: string, query = '') =>
      api()
        .get(`/api/operator/fraud-flags/stats${query}`)
        .set('Authorization', `Bearer ${token}`);

    it('16. không có token thì 401, customer thì 403; operator, auditor, admin xem được', async () => {
      await api().get('/api/operator/fraud-flags/stats').expect(401);
      const res = await stats(tokens.customer).expect(403);
      expect(res.body.code).toBe('FORBIDDEN');
      for (const role of ['operator', 'auditor', 'admin']) {
        await stats(tokens[role]).expect(200);
      }
    });

    it('17. đủ 5 luật theo thứ tự cố định, overall bằng tổng, precision = confirmed / đã xử lý', async () => {
      const res = await stats(tokens.auditor).expect(200);
      expect(res.body.days).toBe(30);
      expect(
        res.body.rules.map((r: { ruleCode: string }) => r.ruleCode),
      ).toEqual([
        'LARGE_AMOUNT',
        'HIGH_VELOCITY',
        'NEW_PAYEE_LARGE',
        'DRAIN_ACCOUNT',
        'ML_ANOMALY',
      ]);
      type Counts = {
        total: number;
        open: number;
        confirmed: number;
        dismissed: number;
        precision: number | null;
      };
      const rules = res.body.rules as Counts[];
      for (const key of ['total', 'open', 'confirmed', 'dismissed'] as const) {
        expect(res.body.overall[key]).toBe(
          rules.reduce((sum, r) => sum + r[key], 0),
        );
      }
      for (const r of [...rules, res.body.overall as Counts]) {
        expect(r.total).toBe(r.open + r.confirmed + r.dismissed);
        const reviewed = r.confirmed + r.dismissed;
        expect(r.precision).toBe(reviewed ? r.confirmed / reviewed : null);
      }
    });

    it('18. đếm đúng theo luật và trạng thái, cảnh báo cũ hơn số ngày thì không tính', async () => {
      type Rule = {
        ruleCode: string;
        total: number;
        confirmed: number;
        dismissed: number;
      };
      const rule = (body: { rules: Rule[] }, code: string) =>
        body.rules.find((r) => r.ruleCode === code)!;
      const before = (await stats(tokens.operator).expect(200)).body;
      const beforeWide = (await stats(tokens.operator, '?days=60').expect(200))
        .body;

      // ML_ANOMALY: 1 confirmed, 1 dismissed hôm nay. NEW_PAYEE_LARGE: 1 open cách đây 40 ngày
      await owner.query(
        `INSERT INTO fraud_flags (transaction_id, rule_code, score, status, reviewed_by, reviewed_at, note, created_at)
         VALUES ($1, 'ML_ANOMALY', 91, 'confirmed', $3, now(), NULL, now()),
                ($2, 'ML_ANOMALY', 77, 'dismissed', $3, now(), 'Khách quen', now()),
                ($2, 'NEW_PAYEE_LARGE', 70, 'open', NULL, NULL, NULL, now() - interval '40 days')`,
        [transactionIds[0], transactionIds[1], operator.id],
      );
      try {
        const after = (await stats(tokens.operator).expect(200)).body;
        const ml = rule(before, 'ML_ANOMALY');
        expect(rule(after, 'ML_ANOMALY')).toMatchObject({
          total: ml.total + 2,
          confirmed: ml.confirmed + 1,
          dismissed: ml.dismissed + 1,
        });
        expect(after.overall.total).toBe(before.overall.total + 2);

        // 40 ngày trước: ngoài khung 30 ngày mặc định, trong khung 60 ngày
        expect(rule(after, 'NEW_PAYEE_LARGE')).toEqual(
          rule(before, 'NEW_PAYEE_LARGE'),
        );
        const afterWide = (await stats(tokens.operator, '?days=60').expect(200))
          .body;
        expect(afterWide.days).toBe(60);
        expect(rule(afterWide, 'NEW_PAYEE_LARGE').total).toBe(
          rule(beforeWide, 'NEW_PAYEE_LARGE').total + 1,
        );
        expect(Date.parse(afterWide.since)).toBeLessThan(
          Date.parse(after.since),
        );
      } finally {
        await owner.query(
          `DELETE FROM fraud_flags WHERE transaction_id = ANY($1::uuid[])
           AND rule_code IN ('ML_ANOMALY', 'NEW_PAYEE_LARGE')`,
          [transactionIds],
        );
      }
    });

    it.each(['?days=0', '?days=366', '?days=abc'])(
      '19. tham số sai (%s) thì 400 VALIDATION_ERROR',
      async (query) => {
        const res = await stats(tokens.operator, query).expect(400);
        expect(res.body.code).toBe('VALIDATION_ERROR');
      },
    );
  });

  describe('PATCH /api/operator/fraud-flags/:id', () => {
    const review = (token: string, id: string, body: object) =>
      api()
        .patch(`/api/operator/fraud-flags/${id}`)
        .set('Authorization', `Bearer ${token}`)
        .send(body);

    /**
     * Thêm một cảnh báo open mới, mặc định vào giao dịch thứ hai. Mỗi cặp (giao dịch, luật)
     * chỉ dùng một lần vì UNIQUE (transaction_id, rule_code).
     */
    const openFlag = async (
      ruleCode: string,
      transactionId = transactionIds[1],
    ) => {
      const [{ id }] = (await owner.query(
        `INSERT INTO fraud_flags (transaction_id, rule_code, score)
         VALUES ($1, $2, 70) RETURNING id`,
        [transactionId, ruleCode],
      )) as { id: string }[];
      return id;
    };

    const auditOf = (flagId: string) =>
      owner.query(
        `SELECT actor_id AS "actorId", actor_role AS "actorRole", action,
                target_type AS "targetType", metadata
         FROM audit_logs WHERE target_id = $1 ORDER BY created_at`,
        [flagId],
      ) as Promise<
        {
          actorId: string;
          actorRole: string;
          action: string;
          targetType: string;
          metadata: Record<string, unknown>;
        }[]
      >;

    it('7. auditor và customer không xử lý được (403), cảnh báo vẫn open', async () => {
      for (const role of ['auditor', 'customer']) {
        const res = await review(tokens[role], flagIds[0], {
          status: 'confirmed',
        }).expect(403);
        expect(res.body.code).toBe('FORBIDDEN');
      }
      const [{ status }] = (await owner.query(
        `SELECT status FROM fraud_flags WHERE id = $1`,
        [flagIds[0]],
      )) as { status: string }[];
      expect(status).toBe('open');
    });

    it('8. operator xác nhận không cần note: trả cảnh báo đã xử lý, ghi audit log cùng transaction', async () => {
      const id = await openFlag('LARGE_AMOUNT');

      const res = await review(tokens.operator, id, {
        status: 'confirmed',
      }).expect(200);

      expect(res.body).toMatchObject({
        id,
        ruleCode: 'LARGE_AMOUNT',
        status: 'confirmed',
        reviewedBy: { id: operator.id, fullName: operator.fullName },
        reviewedAt: expect.any(String),
        note: null,
        transaction: { id: transactionIds[1] },
      });
      expect(await auditOf(id)).toEqual([
        {
          actorId: operator.id,
          actorRole: 'operator',
          action: 'fraud_flag_reviewed',
          targetType: 'fraud_flag',
          metadata: {
            transactionId: transactionIds[1],
            ruleCode: 'LARGE_AMOUNT',
            status: 'confirmed',
            note: null,
          },
        },
      ]);
    });

    it('9. admin bỏ qua cảnh báo kèm note, note được bỏ khoảng trắng hai đầu', async () => {
      const id = await openFlag('HIGH_VELOCITY');

      const res = await review(tokens.admin, id, {
        status: 'dismissed',
        note: '  Khách chuyển tiền mua nhà  ',
      }).expect(200);

      expect(res.body).toMatchObject({
        status: 'dismissed',
        note: 'Khách chuyển tiền mua nhà',
      });
      const [log] = await auditOf(id);
      expect(log).toMatchObject({
        actorRole: 'admin',
        metadata: { status: 'dismissed', note: 'Khách chuyển tiền mua nhà' },
      });
    });

    it('10. cảnh báo đã xử lý thì 409 FRAUD_FLAG_ALREADY_REVIEWED, không ghi đè, không thêm audit log', async () => {
      // flagIds[1] đã confirmed từ trước
      const res = await review(tokens.operator, flagIds[1], {
        status: 'dismissed',
        note: 'Đổi ý',
      }).expect(409);

      expect(res.body).toMatchObject({
        code: 'FRAUD_FLAG_ALREADY_REVIEWED',
        details: { status: 'confirmed' },
      });
      const [row] = (await owner.query(
        `SELECT status, note FROM fraud_flags WHERE id = $1`,
        [flagIds[1]],
      )) as { status: string; note: string }[];
      expect(row).toEqual({ status: 'confirmed', note: 'Đã gọi xác minh' });
      expect(await auditOf(flagIds[1])).toEqual([]);
    });

    it('11. hai operator xử lý cùng lúc: chỉ một người thắng, người kia nhận 409', async () => {
      const id = await openFlag('NEW_PAYEE_LARGE');

      // Giữ khóa dòng trước, để hai request chắc chắn chồng lên nhau thay vì chạy lần lượt.
      // Không có FOR UPDATE trong service thì cả hai cùng đọc thấy open và cùng trả 200.
      const holder = owner.createQueryRunner();
      await holder.connect();
      await holder.startTransaction();
      let results: { status: number }[];
      try {
        await holder.query(
          `SELECT 1 FROM fraud_flags WHERE id = $1 FOR UPDATE`,
          [id],
        );
        const pending = Promise.all([
          review(tokens.operator, id, { status: 'confirmed' }),
          review(tokens.admin, id, {
            status: 'dismissed',
            note: 'Bình thường',
          }),
        ]);
        await sleep(300);
        await holder.commitTransaction();
        results = await pending;
      } finally {
        if (holder.isTransactionActive) await holder.rollbackTransaction();
        await holder.release();
      }

      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        200, 409,
      ]);
      expect(await auditOf(id)).toHaveLength(1);
    });

    it('12. cảnh báo không tồn tại thì 404 FRAUD_FLAG_NOT_FOUND', async () => {
      const res = await review(
        tokens.operator,
        '00000000-0000-4000-8000-000000000000',
        { status: 'confirmed' },
      ).expect(404);
      expect(res.body.code).toBe('FRAUD_FLAG_NOT_FOUND');
    });

    it.each([
      [
        'status khác confirmed, dismissed',
        { status: 'open' },
        'status chỉ nhận "confirmed" hoặc "dismissed"',
      ],
      [
        'dismissed không gửi note',
        { status: 'dismissed' },
        'note bắt buộc khi bỏ qua cảnh báo',
      ],
      [
        'dismissed note null',
        { status: 'dismissed', note: null },
        'note bắt buộc khi bỏ qua cảnh báo',
      ],
      [
        'dismissed note rỗng',
        { status: 'dismissed', note: '' },
        'note bắt buộc khi bỏ qua cảnh báo',
      ],
      [
        'dismissed note chỉ có khoảng trắng',
        { status: 'dismissed', note: '   ' },
        'note bắt buộc khi bỏ qua cảnh báo',
      ],
      [
        'note quá 500 ký tự',
        { status: 'confirmed', note: 'x'.repeat(501) },
        'note tối đa 500 ký tự',
      ],
      [
        'note không phải chuỗi',
        { status: 'confirmed', note: 123 },
        'note phải là chuỗi',
      ],
    ])(
      '13. %s thì 400 VALIDATION_ERROR, đúng một câu lỗi',
      async (_case, body, message) => {
        const res = await review(tokens.operator, flagIds[0], body).expect(400);
        expect(res.body.code).toBe('VALIDATION_ERROR');
        expect(res.body.details).toEqual([message]);
      },
    );

    it.each([
      ['rỗng', '', 'DRAIN_ACCOUNT'],
      ['chỉ có khoảng trắng', '   ', 'NEW_PAYEE_LARGE'],
    ])(
      '15. xác nhận kèm note %s (form để trống ô ghi chú) thì 200, note lưu null',
      async (_case, note, ruleCode) => {
        const id = await openFlag(ruleCode, transactionIds[0]);

        const res = await review(tokens.operator, id, {
          status: 'confirmed',
          note,
        }).expect(200);

        expect(res.body).toMatchObject({ status: 'confirmed', note: null });
        const [log] = await auditOf(id);
        expect(log.metadata).toMatchObject({ status: 'confirmed', note: null });
      },
    );

    it('14. id không phải UUID thì 400', async () => {
      await review(tokens.operator, 'abc', { status: 'confirmed' }).expect(400);
    });
  });
});
