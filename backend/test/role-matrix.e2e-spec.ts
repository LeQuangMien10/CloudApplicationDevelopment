import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import {
  openOwnerDataSource,
  withLedgerMaintenance,
} from './support/owner-data-source.js';

// Ma trận phân quyền endpoint × vai trò — phủ các cặp chưa có e2e riêng.
// Toàn bộ hành vi phản ánh CODE THẬT, docs: docs/ma-tran-endpoint-vai-tro.md
describe('Ma trận phân quyền endpoint × vai trò (e2e)', () => {
  let app: INestApplication<App>;
  let tokens: Record<string, string>;
  let owner: DataSource;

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
    tokens = {
      customer: await login('an@example.com', 'Password@123'),
      operator: await login('operator@bank.local', 'Staff@123'),
      auditor: await login('auditor@bank.local', 'Staff@123'),
      admin: await login('admin@bank.local', 'Admin@123'),
    };
  });

  afterAll(async () => {
    await owner?.destroy();
    await app.close();
  });

  function get(path: string, token?: string) {
    const req = request(app.getHttpServer()).get(path);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  }

  function post(path: string, token?: string, body?: Record<string, unknown>) {
    const req = request(app.getHttpServer()).post(path);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body ?? {});
  }

  it('POST /reconciliation/run: customer và operator 403 (auditor/admin đã phủ ở reconciliation.e2e)', async () => {
    for (const role of ['customer', 'operator']) {
      const res = await post('/api/reconciliation/run', tokens[role]).expect(
        403,
      );
      expect(res.body.code).toBe('FORBIDDEN');
    }
  });

  it('/accounts/me: operator/auditor trả mảng rỗng; admin thấy tài khoản quỹ; customer thấy tài khoản mình', async () => {
    for (const role of ['operator', 'auditor']) {
      const res = await get('/api/accounts/me', tokens[role]).expect(200);
      expect(res.body).toEqual([]);
    }
    // admin sở hữu tài khoản quỹ 000000000000 (seed); /accounts/me không trả isSystem
    const adminMe = await get('/api/accounts/me', tokens.admin).expect(200);
    expect(adminMe.body).toHaveLength(1);
    expect(adminMe.body[0]).toMatchObject({ accountNumber: '000000000000' });

    const me = await get('/api/accounts/me', tokens.customer).expect(200);
    expect(me.body).toHaveLength(1);
    expect(me.body[0].accountNumber).not.toBe('000000000000');
  });

  it('GET /transactions: operator/auditor 404 ACCOUNT_NOT_FOUND (hành vi code thật — xem mục lệch api.md trong ma trận); admin đi qua quỹ thì 200', async () => {
    for (const role of ['operator', 'auditor']) {
      const res = await get('/api/transactions', tokens[role]).expect(404);
      expect(res.body.code).toBe('ACCOUNT_NOT_FOUND');
    }
    // admin sở hữu tài khoản quỹ — history của quỹ (có deposit từ các e2e)
    await get('/api/transactions', tokens.admin).expect(200);
    await get('/api/transactions', tokens.customer).expect(200);
  });

  it('GET /transactions/:id: staff 404 TRANSACTION_NOT_FOUND (staff không nằm ở hai bên giao dịch)', async () => {
    // lấy một giao dịch của customer An làm id mẫu
    const list = await get('/api/transactions', tokens.customer).expect(200);
    const txId = list.body.transactions[0].id;
    expect(txId).toBeTruthy();

    const res = await get(`/api/transactions/${txId}`, tokens.operator).expect(
      404,
    );
    expect(res.body.code).toBe('TRANSACTION_NOT_FOUND');
    await get(`/api/transactions/${txId}`, tokens.customer).expect(200);
  });

  it('POST /transactions/transfer: operator không có tài khoản nguồn -> 404 SENDER_ACCOUNT_NOT_FOUND', async () => {
    const me = await get('/api/accounts/me', tokens.customer).expect(200);

    const res = await request(app.getHttpServer())
      .post('/api/transactions/transfer')
      .set('Authorization', `Bearer ${tokens.operator}`)
      .set('Idempotency-Key', `role-matrix-op-${Date.now()}`)
      .send({
        fromAccountId: me.body[0].id,
        toAccountNumber: '100000000002',
        amount: '50000.00',
      })
      .expect(404);
    expect(res.body.code).toBe('SENDER_ACCOUNT_NOT_FOUND');
  });

  it('POST /transactions/transfer: admin chuyển từ tài khoản quỹ -> 404 SENDER_ACCOUNT_NOT_FOUND kể cả khi quỹ dương (issue #38)', async () => {
    const adminMe = await get('/api/accounts/me', tokens.admin).expect(200);
    const fundId = adminMe.body[0].id as string;
    const description = `role-matrix-quy-${Date.now()}`;
    const balanceOf = async (where: string, value: string) =>
      (
        (await owner.query(
          `SELECT id, balance FROM accounts WHERE ${where} = $1`,
          [value],
        )) as { id: string; balance: string }[]
      )[0];
    const fundBefore = await balanceOf('id', fundId);
    const recipientBefore = await balanceOf('account_number', '100000000002');

    // Quỹ luôn âm vì chỉ chi ra; cho dương để chắc bị chặn do isSystem,
    // không phải do INSUFFICIENT_FUNDS
    await owner.query(`UPDATE accounts SET balance = $1 WHERE id = $2`, [
      '1000000.00',
      fundId,
    ]);
    try {
      const res = await request(app.getHttpServer())
        .post('/api/transactions/transfer')
        .set('Authorization', `Bearer ${tokens.admin}`)
        .set('Idempotency-Key', `role-matrix-quy-${Date.now()}`)
        .send({
          fromAccountId: fundId,
          toAccountNumber: '100000000002',
          amount: '50000.00',
          description,
        })
        .expect(404);
      expect(res.body.code).toBe('SENDER_ACCOUNT_NOT_FOUND');
      expect(res.body.message).toBe('Không tìm thấy tài khoản người gửi');

      expect((await balanceOf('id', fundId)).balance).toBe('1000000.00');
      expect((await balanceOf('account_number', '100000000002')).balance).toBe(
        recipientBefore.balance,
      );
      // Không lưu cả giao dịch failed
      const rows = (await owner.query(
        `SELECT count(*)::int AS n FROM transactions WHERE description = $1`,
        [description],
      )) as { n: number }[];
      expect(rows[0].n).toBe(0);
    } finally {
      // Trả quỹ về số dư cũ. Nếu lỗi tái diễn và tiền đã ra khỏi quỹ thì xóa
      // giao dịch đó và trả số dư bên nhận, để đối soát không lệch
      await withLedgerMaintenance(owner, async (manager) => {
        const txIds = `SELECT id FROM transactions WHERE description = $1`;
        await manager.query(
          `DELETE FROM idempotency_keys WHERE transaction_id IN (${txIds})`,
          [description],
        );
        await manager.query(
          `DELETE FROM ledger_entries WHERE transaction_id IN (${txIds})`,
          [description],
        );
        await manager.query(
          `DELETE FROM outbox_events WHERE payload->>'transactionId' IN (SELECT id::text FROM transactions WHERE description = $1)`,
          [description],
        );
        await manager.query(`DELETE FROM transactions WHERE description = $1`, [
          description,
        ]);
        await manager.query(`UPDATE accounts SET balance = $1 WHERE id = $2`, [
          fundBefore.balance,
          fundId,
        ]);
        await manager.query(`UPDATE accounts SET balance = $1 WHERE id = $2`, [
          recipientBefore.balance,
          recipientBefore.id,
        ]);
      });
    }
  });

  it('GET /transactions/:id với admin: giao dịch khách-khách 404, giao dịch nạp (quỹ là bên gửi) 200', async () => {
    // tạo giao dịch khách-khách: An chuyển sang tài khoản customer thứ hai (seed)
    const me = await get('/api/accounts/me', tokens.customer).expect(200);
    const transfer = await request(app.getHttpServer())
      .post('/api/transactions/transfer')
      .set('Authorization', `Bearer ${tokens.customer}`)
      .set('Idempotency-Key', `role-matrix-tx-${Date.now()}`)
      .send({
        fromAccountId: me.body[0].id,
        toAccountNumber: '100000000002',
        amount: '50000.00',
      })
      .expect(201);
    const customerTxId = transfer.body.transaction.id as string;
    expect(customerTxId).toBeTruthy();

    // admin không phải bên nào của giao dịch khách-khách -> 404
    const adminRes = await get(
      `/api/transactions/${customerTxId}`,
      tokens.admin,
    ).expect(404);
    expect(adminRes.body.code).toBe('TRANSACTION_NOT_FOUND');

    // giao dịch nạp: quỹ 000000000000 (admin sở hữu) là bên gửi -> admin xem được
    const adminList = await get('/api/transactions', tokens.admin).expect(200);
    const depositTx = adminList.body.transactions.find(
      (t: { fromAccount?: { accountNumber?: string } }) =>
        t.fromAccount?.accountNumber === '000000000000',
    );
    expect(depositTx).toBeTruthy();
    await get(`/api/transactions/${depositTx.id}`, tokens.admin).expect(200);
  });

  it('tra cứu staff: operator thấy số dư, auditor không (GET /operator/accounts?accountNumber=)', async () => {
    const operatorView = await get(
      '/api/operator/accounts?accountNumber=100000000001',
      tokens.operator,
    ).expect(200);
    expect(operatorView.body).toHaveProperty('balance');

    const auditorView = await get(
      '/api/operator/accounts?accountNumber=100000000001',
      tokens.auditor,
    ).expect(200);
    expect(auditorView.body).not.toHaveProperty('balance');

    // endpoint /accounts/lookup dùng cho màn hình chuyển khoản: mọi vai trò
    // đăng nhập đều chỉ nhận 3 trường, không có balance
    const customerView = await get(
      '/api/accounts/lookup/100000000002',
      tokens.customer,
    ).expect(200);
    expect(customerView.body).not.toHaveProperty('balance');
  });

  it('hộp thông báo (F13): chưa đăng nhập 401; staff gọi được, không có thông báo nào', async () => {
    const notificationId = '00000000-0000-0000-0000-000000000000';
    await get('/api/notifications').expect(401);
    await post('/api/notifications/read-all').expect(401);
    await request(app.getHttpServer())
      .patch(`/api/notifications/${notificationId}/read`)
      .expect(401);

    // Staff không có tài khoản nhận tiền; admin sở hữu quỹ nhưng quỹ chỉ là bên gửi
    for (const role of ['operator', 'auditor', 'admin']) {
      const list = await get('/api/notifications', tokens[role]).expect(200);
      expect(list.body).toMatchObject({
        notifications: [],
        total: 0,
        unreadCount: 0,
      });
      const readAll = await post(
        '/api/notifications/read-all',
        tokens[role],
      ).expect(200);
      expect(readAll.body).toEqual({ updated: 0 });
      const read = await request(app.getHttpServer())
        .patch(`/api/notifications/${notificationId}/read`)
        .set('Authorization', `Bearer ${tokens[role]}`)
        .expect(404);
      expect(read.body.code).toBe('NOTIFICATION_NOT_FOUND');
    }
  });
});
