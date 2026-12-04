import { randomUUID } from 'node:crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import { buildDataSourceOptions } from '../src/database/typeorm.config.js';
import {
  type FraudFeatureSet,
  FraudFeaturesService,
} from '../src/fraud/fraud-features.service.js';
import { openOwnerDataSource } from './support/owner-data-source.js';

/**
 * Mốc t của giao dịch đang chấm: 16:30 UTC là 23:30 giờ Việt Nam.
 * Thời điểm các giao dịch khác ghi bằng interval so với mốc này, tính trong SQL.
 */
const T = '2026-03-10T16:30:00Z';

/** Ném ra để rollback transaction dựng dữ liệu, không để lại gì trong DB dev. */
class Rollback extends Error {}

describe('Đặc trưng F6 tính bằng SQL (e2e)', () => {
  let moduleRef: TestingModule;
  let owner: DataSource;
  const service = new FraudFeaturesService();

  beforeAll(async () => {
    // Nạp .env như app, rồi mới mở kết nối owner
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          envFilePath: ['.env', '../.env'],
        }),
        TypeOrmModule.forRootAsync({
          useFactory: () => buildDataSourceOptions(),
        }),
      ],
    }).compile();
    await moduleRef.init();
    owner = await openOwnerDataSource();
  });

  afterAll(async () => {
    await owner.destroy();
    await moduleRef.close();
  });

  /**
   * Dựng dữ liệu bằng owner trong một transaction rồi rollback. Trigger kiểm tra sổ cái của
   * giao dịch completed chỉ chạy lúc commit, nên giao dịch lịch sử không cần dòng sổ cái.
   */
  async function inRollback(fn: (m: EntityManager) => Promise<void>) {
    try {
      await owner.transaction(async (m) => {
        await fn(m);
        throw new Rollback();
      });
    } catch (err) {
      if (!(err instanceof Rollback)) throw err;
    }
  }

  /** Tạo user và tài khoản, mở tài khoản cách mốc t một khoảng (interval của PostgreSQL). */
  async function account(m: EntityManager, openedBefore = '365 days') {
    const [{ id: userId }] = (await m.query(
      `INSERT INTO users (full_name, email, password_hash)
       VALUES ('E2E fraud features', $1, 'x') RETURNING id`,
      [`e2e-fraud-${randomUUID()}@test.local`],
    )) as { id: string }[];
    const number = `99${String(Math.floor(Math.random() * 1e10)).padStart(10, '0')}`;
    const [{ id }] = (await m.query(
      `INSERT INTO accounts (user_id, account_number, created_at)
       VALUES ($1, $2, $3::timestamptz - $4::interval) RETURNING id`,
      [userId, number, T, openedBefore],
    )) as { id: string }[];
    return id;
  }

  /** Chèn giao dịch tại t + offset. Mặc định là chuyển khoản completed. */
  async function tx(
    m: EntityManager,
    from: string,
    to: string,
    amount: string,
    offset: string,
    opts: { status?: string; type?: string } = {},
  ) {
    const [{ id }] = (await m.query(
      `INSERT INTO transactions (type, status, from_account_id, to_account_id, amount, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::timestamptz + $7::interval) RETURNING id`,
      [
        opts.type ?? 'transfer',
        opts.status ?? 'completed',
        from,
        to,
        amount,
        T,
        offset,
      ],
    )) as { id: string }[];
    return id;
  }

  /** Giao dịch đang chấm, kèm 2 dòng sổ cái. balanceAfter là số dư người gửi sau giao dịch. */
  async function scored(
    m: EntityManager,
    from: string,
    to: string,
    amount: string,
    balanceAfter: string,
    offset = '0',
  ) {
    const id = await tx(m, from, to, amount, offset);
    await m.query(
      `INSERT INTO ledger_entries (transaction_id, account_id, direction, amount, balance_after)
       VALUES ($1, $2, 'debit', $4, $5), ($1, $3, 'credit', $4, $4)`,
      [id, from, to, amount, balanceAfter],
    );
    return id;
  }

  const compute = (m: EntityManager, id: string) =>
    service.compute(m, id) as Promise<FraudFeatureSet>;

  it('1. tính đủ 11 đặc trưng và số giao dịch 30 ngày', async () => {
    await inRollback(async (m) => {
      const [a, b, c, d, e] = [
        // 120,5 ngày, viết theo giờ để không phụ thuộc múi giờ của phiên
        await account(m, '2892 hours'),
        await account(m),
        await account(m),
        await account(m),
        await account(m),
      ];
      // Lịch sử chuyển đi của A: 3 lần completed trong 30 ngày, 1 lần ngoài 30 ngày
      await tx(m, a, c, '100000.00', '-10 days');
      await tx(m, a, c, '200000.00', '-20 days');
      await tx(m, a, c, '300000.00', '-2 hours');
      await tx(m, a, c, '999999.00', '-31 days');
      // Failed: tính vào tx_count_*, không tính vào trung bình
      await tx(m, a, c, '50000.00', '-3 minutes', { status: 'failed' });
      // Người gửi vào B trong 24 giờ: C hai lần, D một lần
      await tx(m, c, b, '10000.00', '-1 hour');
      await tx(m, c, b, '10000.00', '-6 hours');
      await tx(m, d, b, '10000.00', '-5 hours');
      // Người gửi vào A trong 24 giờ: C, D. Deposit từ E không tính
      await tx(m, c, a, '10000.00', '-30 minutes');
      await tx(m, d, a, '10000.00', '-23 hours');
      await tx(m, e, a, '10000.00', '-1 hour', { type: 'deposit' });

      const id = await scored(m, a, b, '3000000.00', '1000000.00');
      const result = await compute(m, id);

      expect(result).toMatchObject({
        transactionId: id,
        amount: '3000000.00',
        completedCount30d: 3,
      });
      const f = result.features;
      expect(f.log_amount).toBeCloseTo(Math.log(3_000_001), 9);
      // Trung bình (100k + 200k + 300k) / 3 = 200k
      expect(f.amount_to_avg30).toBeCloseTo(15, 9);
      expect(f.tx_count_5m).toBe(1);
      expect(f.tx_count_1h).toBe(1);
      expect(f.tx_count_24h).toBe(2);
      expect(f.is_new_payee).toBe(1);
      // 23 giờ Việt Nam
      expect(f.hour_sin).toBeCloseTo(Math.sin((2 * Math.PI * 23) / 24), 9);
      expect(f.hour_cos).toBeCloseTo(Math.cos((2 * Math.PI * 23) / 24), 9);
      // Số dư trước = 1.000.000 + 3.000.000
      expect(f.drain_ratio).toBeCloseTo(0.75, 9);
      expect(f.recipient_fan_in_24h).toBe(2);
      expect(f.sender_fan_in_24h).toBe(2);
      expect(f.account_age_days).toBeCloseTo(120.5, 9);
    });
  });

  it('2. biên khung thời gian [t − khung, t): tính mốc đầu, không tính t và sau t', async () => {
    await inRollback(async (m) => {
      const [a, b, c] = [await account(m), await account(m), await account(m)];
      await tx(m, a, c, '100000.00', '-5 minutes');
      await tx(m, a, c, '1000.00', '-00:05:00.000001', { status: 'failed' });
      await tx(m, a, c, '1000.00', '-24 hours');
      await tx(m, a, c, '1000.00', '-24:00:00.000001');
      await tx(m, a, c, '200000.00', '-720 hours');
      await tx(m, a, c, '1000.00', '-720:00:00.000001');
      // Cùng thời điểm t và sau t: không tính
      await tx(m, a, c, '1000.00', '0');
      await tx(m, a, c, '1000.00', '1 second');
      // Deposit và giao dịch processing: không tính vào đâu
      await tx(m, a, c, '1000.00', '-1 minute', { type: 'deposit' });
      await tx(m, a, c, '1000.00', '-1 minute', { status: 'processing' });

      const id = await scored(m, a, b, '1000.00', '0.00');
      const result = await compute(m, id);

      // Completed trong 720 giờ: -5 phút, -24 giờ, -24 giờ -1µs, -720 giờ (đúng mốc)
      expect(result.completedCount30d).toBe(4);
      expect(result.features).toMatchObject({
        tx_count_5m: 1,
        tx_count_1h: 2,
        tx_count_24h: 3,
      });
      // Trung bình của 100000, 1000, 1000, 200000
      expect(result.features.amount_to_avg30).toBeCloseTo(1000 / 75500, 9);
      // Chuyển hết số dư
      expect(result.features.drain_ratio).toBeCloseTo(1, 9);
    });
  });

  it('3. is_new_payee: chỉ tính chuyển khoản completed trước t, xét cả ngoài 30 ngày', async () => {
    await inRollback(async (m) => {
      const [a, b, c] = [await account(m), await account(m), await account(m)];
      // A đã chuyển cho B từ 90 ngày trước
      await tx(m, a, b, '1000.00', '-90 days');
      // A chỉ từng chuyển thất bại hoặc nạp tiền cho C
      await tx(m, a, c, '1000.00', '-1 day', { status: 'failed' });
      await tx(m, a, c, '1000.00', '-1 day', { type: 'deposit' });
      // C chuyển cho A không làm C thành người nhận quen của A
      await tx(m, c, a, '1000.00', '-1 day');

      const toOld = await scored(m, a, b, '1000.00', '5000.00');
      const toNew = await scored(m, a, c, '1000.00', '5000.00', '1 minute');

      expect((await compute(m, toOld)).features.is_new_payee).toBe(0);
      expect((await compute(m, toNew)).features.is_new_payee).toBe(1);
    });
  });

  it('4. giờ tính theo Asia/Ho_Chi_Minh: 16:59:59 UTC là 23 giờ, 17:00 UTC là 0 giờ', async () => {
    await inRollback(async (m) => {
      const [a, b] = [await account(m), await account(m)];
      // T là 16:30 UTC
      const at23 = await scored(m, a, b, '1000.00', '5000.00', '00:29:59');
      const at0 = await scored(m, a, b, '1000.00', '5000.00', '00:30:00');

      const h23 = (await compute(m, at23)).features;
      const h0 = (await compute(m, at0)).features;
      expect(h23.hour_sin).toBeCloseTo(Math.sin((2 * Math.PI * 23) / 24), 9);
      expect(h23.hour_cos).toBeCloseTo(Math.cos((2 * Math.PI * 23) / 24), 9);
      expect(h0.hour_sin).toBeCloseTo(0, 9);
      expect(h0.hour_cos).toBeCloseTo(1, 9);
    });
  });

  it('5. người gửi chưa có lịch sử: amount_to_avg30 = 1, các số đếm bằng 0', async () => {
    await inRollback(async (m) => {
      const [a, b] = [await account(m, '0 seconds'), await account(m)];
      const id = await scored(m, a, b, '500000.00', '1500000.00');

      const result = await compute(m, id);
      expect(result.completedCount30d).toBe(0);
      expect(result.features).toMatchObject({
        amount_to_avg30: 1,
        tx_count_5m: 0,
        tx_count_1h: 0,
        tx_count_24h: 0,
        is_new_payee: 1,
        recipient_fan_in_24h: 0,
        sender_fan_in_24h: 0,
        account_age_days: 0,
      });
      expect(result.features.drain_ratio).toBeCloseTo(0.25, 9);
    });
  });

  it('6. giao dịch không phải chuyển khoản completed, hoặc không tồn tại, thì trả null', async () => {
    await inRollback(async (m) => {
      const [a, b] = [await account(m), await account(m)];
      const failed = await tx(m, a, b, '1000.00', '0', { status: 'failed' });
      const deposit = await tx(m, a, b, '1000.00', '0', { type: 'deposit' });

      await expect(service.compute(m, failed)).resolves.toBeNull();
      await expect(service.compute(m, deposit)).resolves.toBeNull();
      await expect(service.compute(m, randomUUID())).resolves.toBeNull();
    });
  });

  it('7. chạy được bằng user của app (bank_app), như trong worker', async () => {
    const app = moduleRef.get(DataSource);
    // Không có dòng nào nhưng PostgreSQL vẫn kiểm tra quyền SELECT trên mọi bảng trong câu
    await expect(
      service.compute(app.manager, randomUUID()),
    ).resolves.toBeNull();
  });
});
