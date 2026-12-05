import { Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { Account } from '../src/accounts/entities/account.entity.js';
import { buildDataSourceOptions } from '../src/database/typeorm.config.js';
import { PROCESSING_TIMEOUT_CODE } from '../src/reconciliation/stuck-transactions.service.js';
import {
  SCHEDULED_JOBS_CONFIG,
  type ScheduledJobsConfig,
} from '../src/worker/scheduled-jobs.config.js';
import { ScheduledJobsModule } from '../src/worker/scheduled-jobs.module.js';
import { ScheduledJobsRunner } from '../src/worker/scheduled-jobs.runner.js';
import {
  openOwnerDataSource,
  withLedgerMaintenance,
} from './support/owner-data-source.js';

// Cần PostgreSQL đã migration và seed: docker compose up -d db && npm run seed
describe('Job định kỳ trong worker (F7, e2e)', () => {
  const DESCRIPTION = 'E2E scheduled: processing';
  const CONFIG: ScheduledJobsConfig = {
    enabled: true,
    reconciliationAtUtcMinutes: 0,
    stuckScanIntervalMs: 100,
  };

  let moduleRef: TestingModule;
  let owner: DataSource;
  let runner: ScheduledJobsRunner;
  let startedAt: Date;
  let an: Account;
  let binh: Account;

  /** Giả lập giao dịch treo: processing từ 20 phút trước, chưa có sổ cái. */
  async function insertStuck() {
    const [{ id }] = (await owner.query(
      `INSERT INTO transactions (type, status, from_account_id, to_account_id, amount, description, initiated_by, created_at)
       VALUES ('transfer', 'processing', $1, $2, 5.00, $3, $4, now() - interval '20 minutes')
       RETURNING id`,
      [an.id, binh.id, DESCRIPTION, an.userId],
    )) as { id: string }[];
    return id;
  }

  const statusOf = async (id: string) =>
    (
      (await owner.query(
        `SELECT status, failure_reason AS "failureReason" FROM transactions WHERE id = $1`,
        [id],
      )) as { status: string; failureReason: string | null }[]
    )[0];

  beforeAll(async () => {
    startedAt = new Date();
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          envFilePath: ['.env', '../.env'],
        }),
        // Kết nối bằng user của app (bank_app), như worker thật
        TypeOrmModule.forRootAsync({
          useFactory: () => buildDataSourceOptions(),
        }),
        ScheduledJobsModule,
      ],
    })
      .overrideProvider(SCHEDULED_JOBS_CONFIG)
      .useValue(CONFIG)
      .compile();
    moduleRef.useLogger(new Logger());
    await moduleRef.init();
    owner = await openOwnerDataSource();
    runner = moduleRef.get(ScheduledJobsRunner);

    const accounts = moduleRef.get(DataSource).getRepository(Account);
    an = await accounts.findOneByOrFail({ accountNumber: '100000000001' });
    binh = await accounts.findOneByOrFail({ accountNumber: '100000000002' });
  });

  afterAll(async () => {
    await runner.stop();
    await withLedgerMaintenance(owner, async (m) => {
      await m.query(`DELETE FROM transactions WHERE description = $1`, [
        DESCRIPTION,
      ]);
    });
    // Lần đối soát bù lúc khởi động (nếu có) chỉ là dữ liệu test
    await owner.query(
      `DELETE FROM reconciliation_reports WHERE trigger = 'scheduled' AND run_at >= $1`,
      [startedAt],
    );
    await owner.destroy();
    await moduleRef.close();
  });

  it('worker quét giao dịch treo ngay khi khởi động và lặp lại theo chu kỳ', async () => {
    const first = await insertStuck();
    runner.start();
    await vi.waitFor(
      async () =>
        expect(await statusOf(first)).toEqual({
          status: 'failed',
          failureReason: PROCESSING_TIMEOUT_CODE,
        }),
      { timeout: 5000 },
    );

    // Giao dịch treo xuất hiện sau đó được lần quét kế tiếp xử lý
    const second = await insertStuck();
    await vi.waitFor(
      async () =>
        expect(await statusOf(second)).toMatchObject({ status: 'failed' }),
      { timeout: 5000 },
    );

    await runner.stop();
  });
});
