import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { openOwnerDataSource } from './support/owner-data-source.js';
import { registerCustomer } from './support/register-customer.js';

// Cần PostgreSQL đã chạy migration + seed: npm run db:reset hoặc migration:run + seed
describe('Operator nạp tiền mô phỏng (e2e)', () => {
  let app: INestApplication<App>;
  let owner: DataSource;
  let operatorToken: string;
  let customerToken: string;
  let auditorToken: string;
  let customerAccountId: string;
  let customerAccountNumber: string;
  let fundAccountId: string;

  function deposit(
    token: string,
    accountId: string,
    body: Record<string, unknown>,
    key?: string,
  ) {
    const req = request(app.getHttpServer())
      .post(`/api/operator/accounts/${accountId}/deposit`)
      .set('Authorization', `Bearer ${token}`);
    if (key !== undefined) req.set('Idempotency-Key', key);
    return req.send(body);
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    setupApp(app);
    await app.init();
    owner = await openOwnerDataSource();

    const login = async (identifier: string, password: string) => {
      const res = await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ identifier, password })
        .expect(200);
      return res.body.accessToken as string;
    };
    operatorToken = await login('operator@bank.local', 'Staff@123');
    auditorToken = await login('auditor@bank.local', 'Staff@123');

    // Tự tạo customer riêng — không nạp vào tài khoản seed để không lệch
    // số dư mà các spec khác (vd. transfer) assert
    const customer = await registerCustomer(app, {
      fullName: 'Khách Nạp Tiền',
    });
    customerToken = await login(customer.phone, customer.password);
    customerAccountNumber = customer.accountNumber;
    customerAccountId = (
      await owner.query(
        `SELECT id FROM accounts WHERE account_number = $1`,
        [customer.accountNumber],
      )
    )[0].id;

    fundAccountId = (
      await owner.query(
        `SELECT id FROM accounts WHERE account_number = '000000000000'`,
      )
    )[0].id;
  });

  afterAll(async () => {
    await app.close();
    await owner.destroy();
  });

  const key = () => `dep-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  it('operator nạp thành công -> 201, số dư mới, DB có DEPOSIT + 2 bút toán cân + audit deposit_completed', async () => {
    const amount = '500000.00';
    const res = await deposit(
      operatorToken,
      customerAccountId,
      { amount, content: 'Nạp mô phỏng e2e' },
      key(),
    ).expect(201);

    expect(res.body).toEqual({
      transactionId: expect.any(String),
      accountNumber: customerAccountNumber,
      amount,
      balance: expect.any(String),
    });

    // tổng số dư mọi tài khoản vẫn bằng 0 (quỹ trừ, khách cộng)
    const sum = await owner.query(
      `SELECT sum(balance)::text AS total FROM accounts`,
    );
    expect(Number(sum[0].total)).toBe(0);

    const tx = await owner.query(
      `SELECT t.type, t.status, t.initiated_by, (u.email = 'operator@bank.local') AS la_operator
       FROM transactions t
       LEFT JOIN users u ON u.id = t.initiated_by
       WHERE t.id = $1`,
      [res.body.transactionId],
    );
    expect(tx[0]).toMatchObject({
      type: 'deposit',
      status: 'completed',
      la_operator: true,
    });

    const ledger = await owner.query(
      `SELECT direction, amount, account_id FROM ledger_entries
       WHERE transaction_id = $1 ORDER BY direction`,
      [res.body.transactionId],
    );
    expect(ledger).toHaveLength(2);
    expect(ledger[0].amount).toBe(amount);
    expect(ledger[1].amount).toBe(amount);
    expect(ledger.map((l: { direction: string }) => l.direction).sort()).toEqual(
      ['credit', 'debit'],
    );

    const audit = await owner.query(
      `SELECT metadata FROM audit_logs WHERE action = 'deposit_completed'
       AND target_id = $1`,
      [res.body.transactionId],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toMatchObject({
      amount,
      accountNumber: customerAccountNumber,
    });
  });

  it('customer và auditor gọi -> 403', async () => {
    await deposit(customerToken, customerAccountId, { amount: '1000.00' }, key()).expect(
      403,
    );
    await deposit(auditorToken, customerAccountId, { amount: '1000.00' }, key()).expect(
      403,
    );
  });

  it('amount sai định dạng hoặc không âm -> 400 VALIDATION_ERROR', async () => {
    await deposit(operatorToken, customerAccountId, { amount: 'abc' }, key()).expect(
      400,
    );
    await deposit(operatorToken, customerAccountId, { amount: '-1.00' }, key()).expect(
      400,
    );
  });

  it('thiếu Idempotency-Key -> 400 IDEMPOTENCY_KEY_REQUIRED', async () => {
    const res = await deposit(operatorToken, customerAccountId, {
      amount: '1000.00',
    }).expect(400);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('nạp vào tài khoản quỹ -> 422 CANNOT_MODIFY_SYSTEM_ACCOUNT', async () => {
    const res = await deposit(
      operatorToken,
      fundAccountId,
      { amount: '1000.00' },
      key(),
    ).expect(422);
    expect(res.body.code).toBe('CANNOT_MODIFY_SYSTEM_ACCOUNT');
  });

  it('tài khoản đích frozen -> 422 TARGET_ACCOUNT_NOT_ACTIVE; mở lại thì nạp được', async () => {
    await request(app.getHttpServer())
      .patch(`/api/operator/accounts/${customerAccountId}/status`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ status: 'frozen', reason: 'e2e nạp tiền' })
      .expect(200);

    const frozen = await deposit(
      operatorToken,
      customerAccountId,
      { amount: '1000.00' },
      key(),
    ).expect(422);
    expect(frozen.body.code).toBe('TARGET_ACCOUNT_NOT_ACTIVE');

    await request(app.getHttpServer())
      .patch(`/api/operator/accounts/${customerAccountId}/status`)
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ status: 'active', reason: 'mở lại' })
      .expect(200);

    await deposit(operatorToken, customerAccountId, { amount: '1000.00' }, key()).expect(
      201,
    );
  });

  it('id không tồn tại -> 404 TARGET_ACCOUNT_NOT_FOUND', async () => {
    const res = await deposit(
      operatorToken,
      '00000000-0000-4000-8000-000000000000',
      { amount: '1000.00' },
      key(),
    ).expect(404);
    expect(res.body.code).toBe('TARGET_ACCOUNT_NOT_FOUND');
  });

  it('gửi lại cùng key cùng nội dung -> trả đúng response cũ, không sinh giao dịch thứ hai', async () => {
    const k = key();
    const body = { amount: '2000.00', content: 'Gửi lại' };
    const first = await deposit(operatorToken, customerAccountId, body, k).expect(201);

    const again = await deposit(operatorToken, customerAccountId, body, k).expect(201);
    expect(again.body).toEqual(first.body);

    const count = await owner.query(
      `SELECT count(*)::int AS c FROM transactions WHERE id = $1`,
      [first.body.transactionId],
    );
    expect(count[0].c).toBe(1);
  });

  it('cùng key khác nội dung -> 409 IDEMPOTENCY_CONFLICT', async () => {
    const k = key();
    await deposit(operatorToken, customerAccountId, { amount: '3000.00' }, k).expect(
      201,
    );
    const res = await deposit(
      operatorToken,
      customerAccountId,
      { amount: '3000.00', content: 'Khác trước' },
      k,
    ).expect(409);
    expect(res.body.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('gửi song song 2 request cùng key -> chỉ 1 giao dịch được ghi', async () => {
    const k = key();
    const body = { amount: '4000.00' };
    const [a, b] = await Promise.all([
      deposit(operatorToken, customerAccountId, body, k),
      deposit(operatorToken, customerAccountId, body, k),
    ]);
    expect([a.status, b.status]).toContain(201);

    const saved = await owner.query(
      `SELECT count(*)::int AS c FROM transactions t
       JOIN idempotency_keys ik ON ik.transaction_id = t.id
       WHERE ik.key = $1`,
      [k],
    );
    expect(saved[0].c).toBe(1);
  });

  it('cùng key cùng body nhưng khác accountId -> 409, không trả response của tài khoản kia', async () => {
    // accountId nằm ở URL — phải nằm trong request_hash, nếu không replay
    // nhầm tài khoản sẽ trả response cũ mà không nạp tiền
    const k = key();
    const body = { amount: '6000.00' };
    await deposit(operatorToken, customerAccountId, body, k).expect(201);

    const otherAccount = (
      await owner.query(
        `SELECT a.id FROM accounts a
         JOIN users u ON u.id = a.user_id
         WHERE u.email = 'binh@example.com'`,
      )
    )[0].id;
    const before = await owner.query(
      `SELECT balance::text FROM accounts WHERE id = $1`,
      [otherAccount],
    );

    const res = await deposit(
      operatorToken,
      otherAccount,
      body,
      k,
    ).expect(409);
    expect(res.body.code).toBe('IDEMPOTENCY_CONFLICT');

    // tài khoản kia không nhận được tiền (so với balance trước khi gọi)
    const after = await owner.query(
      `SELECT balance::text FROM accounts WHERE id = $1`,
      [otherAccount],
    );
    expect(Number(after[0].balance)).toBe(Number(before[0].balance));
  });

  it('hạn mức 1 tỷ mỗi lần nạp: vượt -> 400 AMOUNT_LIMIT_EXCEEDED, số dư không đổi; đúng 1 tỷ -> 201', async () => {
    const balanceOf = async () =>
      (
        await owner.query(`SELECT balance FROM accounts WHERE id = $1`, [
          customerAccountId,
        ])
      )[0].balance as string;
    const before = await balanceOf();

    const over = await deposit(
      operatorToken,
      customerAccountId,
      { amount: '1000000000.01' },
      key(),
    ).expect(400);
    expect(over.body.code).toBe('AMOUNT_LIMIT_EXCEEDED');
    expect(over.body.details).toEqual({ maxAmount: '1000000000.00' });
    expect(await balanceOf()).toBe(before);

    await deposit(
      operatorToken,
      customerAccountId,
      { amount: '1000000000.00' },
      key(),
    ).expect(201);
  });
});
