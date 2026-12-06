import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { buildDataSourceOptions } from '../src/database/typeorm.config.js';
import {
  FRAUD_FEATURE_NAMES,
  type FraudFeatureSet,
  FraudFeaturesService,
} from '../src/fraud/fraud-features.service.js';
import {
  createAccount as account,
  inRollback as runInRollback,
} from './support/fraud-fixtures.js';
import { loadAiCsv, readAiCsv } from './support/load-ai-csv.js';
import { openOwnerDataSource } from './support/owner-data-source.js';

/**
 * Kiểm tra khớp đặc trưng Python và SQL (docs/phase2/ai.md mục 4).
 *
 * Nạp bộ fixture ai/tests/fixtures/ vào DB, tính đặc trưng bằng FraudFeaturesService rồi so với
 * features_expected.csv do features.py tính. Ý nghĩa từng giao dịch ghi ở
 * ai/tests/fixtures/build_fixture.py. Lệch thì khả năng cao là lỗi ở hàm nạp, nhất là phần thời
 * gian, trước khi nghi câu SQL.
 */
const FIXTURES = fileURLToPath(
  new URL('../../ai/tests/fixtures/', import.meta.url),
);
const TOLERANCE = 1e-6;

describe('Đặc trưng F6: SQL khớp với features.py (e2e)', () => {
  let moduleRef: TestingModule;
  let owner: DataSource;
  const service = new FraudFeaturesService();
  const transactions = readAiCsv(join(FIXTURES, 'transactions.csv'));
  const expected = readAiCsv(join(FIXTURES, 'features_expected.csv'));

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

  /** Nạp fixture bằng owner rồi rollback, không để lại gì trong DB */
  const withFixture = (fn: (m: EntityManager) => Promise<void>) =>
    runInRollback(owner, async (m) => {
      await loadAiCsv(m, FIXTURES);
      await fn(m);
    });

  it('1. đủ 21 giao dịch completed, 12 đặc trưng lệch dưới 1e-6, completed_count_30d bằng đúng', async () => {
    expect(expected).toHaveLength(21);
    await withFixture(async (m) => {
      const mismatches: unknown[] = [];
      for (const row of expected) {
        const txId = row.transaction_id;
        const result = await service.compute(m, txId);
        if (!result) {
          mismatches.push({ txId, feature: '(compute trả null)' });
          continue;
        }
        if (result.completedCount30d !== Number(row.completed_count_30d)) {
          mismatches.push({
            txId,
            feature: 'completed_count_30d',
            sql: result.completedCount30d,
            python: row.completed_count_30d,
          });
        }
        for (const name of FRAUD_FEATURE_NAMES) {
          const sql = Number(result.features[name]);
          const python = Number(row[name]);
          if (!(Math.abs(sql - python) < TOLERANCE)) {
            mismatches.push({ txId, feature: name, sql, python });
          }
        }
      }
      expect(mismatches).toEqual([]);
    });
  });

  it('2. giao dịch failed trong fixture thì compute trả null', async () => {
    const failed = transactions.filter((t) => t.status === 'failed');
    expect(failed.length).toBeGreaterThan(0);
    await withFixture(async (m) => {
      for (const t of failed) {
        await expect(service.compute(m, t.transaction_id)).resolves.toBeNull();
      }
    });
  });

  it('3. deposit vào và ra khỏi tài khoản gửi ngay trước MAIN không làm đổi đặc trưng của MAIN', async () => {
    // MAIN là giao dịch duy nhất có nhãn ACCOUNT_DRAIN, xem build_fixture.py
    const main = transactions.filter((t) => t.anomaly_type === 'ACCOUNT_DRAIN');
    expect(main).toHaveLength(1);
    const { transaction_id: mainId, from_account_id: sender } = main[0];

    await withFixture(async (m) => {
      const before = (await service.compute(m, mainId)) as FraudFeatureSet;
      expect(before).not.toBeNull();

      // Tài khoản mới, chưa giao dịch với người gửi. Không lọc type = 'transfer' thì:
      // deposit vào làm tăng sender_fan_in_24h; deposit ra làm đổi tx_count_*, amount_to_avg30
      // và completed_count_30d.
      const other = await account(m);
      const deposit = (from: string, to: string) =>
        m.query(
          `INSERT INTO transactions (type, status, from_account_id, to_account_id, amount, created_at)
           SELECT 'deposit', 'completed', $1, $2, '1000000.00', created_at - interval '1 minute'
           FROM transactions WHERE id = $3`,
          [from, to, mainId],
        );
      await deposit(other, sender);
      await deposit(sender, other);

      await expect(service.compute(m, mainId)).resolves.toEqual(before);
    });
  });
});
