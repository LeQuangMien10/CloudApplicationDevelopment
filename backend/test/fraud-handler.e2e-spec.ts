import { randomUUID } from 'node:crypto';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import { buildDataSourceOptions } from '../src/database/typeorm.config.js';
import { FraudWorkerModule } from '../src/fraud/fraud-worker.module.js';
import {
  FRAUD_SCORER,
  type FraudModelScore,
} from '../src/fraud/fraud-scorer.js';
import {
  OutboxEventType,
  type TransferCompletedPayload,
} from '../src/outbox/entities/outbox-event.entity.js';
import {
  type OutboxHandler,
  OutboxHandlerRegistry,
} from '../src/worker/outbox-handler.registry.js';
import {
  createAccount,
  inRollback as runInRollback,
  insertScoredTransfer,
  insertTransaction,
} from './support/fraud-fixtures.js';

/**
 * Chạy handler lấy từ registry, không qua processor.processNext(): processNext lấy mọi sự kiện
 * pending trong DB, kể cả sự kiện thật trên DB dev. Cơ chế lấy sự kiện đã có e2e ở F5.
 * Dữ liệu dựng bằng bank_app (user của worker) rồi rollback, nên kiểm tra luôn quyền ghi.
 */
describe('Handler TRANSFER_COMPLETED của F6 (e2e)', () => {
  let moduleRef: TestingModule;
  let app: DataSource;
  let handler: OutboxHandler<OutboxEventType.TRANSFER_COMPLETED>;
  /** Kết quả giả của dịch vụ chấm điểm, từng test đặt lại */
  let modelResult: FraudModelScore | null;
  const scorer = { score: vi.fn(() => Promise.resolve(modelResult)) };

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
        FraudWorkerModule,
      ],
    })
      .overrideProvider(FRAUD_SCORER)
      .useValue(scorer)
      .compile();
    await moduleRef.init();
    app = moduleRef.get(DataSource);
    handler = moduleRef
      .get(OutboxHandlerRegistry)
      .get(OutboxEventType.TRANSFER_COMPLETED)!;
  });

  beforeEach(() => {
    modelResult = null;
    scorer.score.mockClear();
  });

  afterAll(async () => {
    await moduleRef.close();
  });

  const inRollback = (fn: (m: EntityManager) => Promise<void>) =>
    runInRollback(app, fn);

  /** Payload giống OutboxService ghi khi chuyển khoản thành công */
  const payload = (
    transactionId: string,
    from: string,
    to: string,
    amount: string,
  ): TransferCompletedPayload => ({
    transactionId,
    fromAccountId: from,
    toAccountId: to,
    amount,
  });

  const flagsOf = (m: EntityManager, transactionId: string) =>
    m.query(
      `SELECT rule_code AS "ruleCode", score, status, reviewed_by AS "reviewedBy"
       FROM fraud_flags WHERE transaction_id = $1 ORDER BY rule_code`,
      [transactionId],
    ) as Promise<
      {
        ruleCode: string;
        score: number;
        status: string;
        reviewedBy: string | null;
      }[]
    >;

  /**
   * A có 3 giao dịch 100.000 trong 30 ngày và 5 lần chuyển thất bại trong 5 phút,
   * rồi chuyển 25.000.000 cho người nhận mới B, còn lại 1.000.000: trúng cả 4 luật.
   */
  async function suspiciousTransfer(m: EntityManager) {
    const [a, b, c] = [
      await createAccount(m),
      await createAccount(m),
      await createAccount(m),
    ];
    for (const offset of ['-1 day', '-2 days', '-3 days']) {
      await insertTransaction(m, a, c, '100000.00', offset);
    }
    for (const offset of [
      '-1 minute',
      '-2 minutes',
      '-3 minutes',
      '-4 minutes',
      '-4 minutes 30 seconds',
    ]) {
      await insertTransaction(m, a, c, '1000.00', offset, { status: 'failed' });
    }
    const id = await insertScoredTransfer(m, a, b, '25000000.00', '1000000.00');
    return payload(id, a, b, '25000000.00');
  }

  /** A chuyển 200.000 cho người nhận quen C, lịch sử bình thường: không trúng luật nào */
  async function normalTransfer(m: EntityManager) {
    const [a, c] = [await createAccount(m), await createAccount(m)];
    for (const offset of ['-1 day', '-5 days', '-9 days']) {
      await insertTransaction(m, a, c, '150000.00', offset);
    }
    const id = await insertScoredTransfer(m, a, c, '200000.00', '5000000.00');
    return payload(id, a, c, '200000.00');
  }

  it('1. FraudWorkerModule đăng ký handler TRANSFER_COMPLETED với worker', () => {
    expect(handler).toBeTypeOf('function');
    expect(moduleRef.get(OutboxHandlerRegistry).eventTypes()).toContain(
      OutboxEventType.TRANSFER_COMPLETED,
    );
  });

  it('2. trúng 4 luật thì ghi 4 cảnh báo open với điểm theo luật', async () => {
    await inRollback(async (m) => {
      const event = await suspiciousTransfer(m);

      await handler(m, event);

      expect(await flagsOf(m, event.transactionId)).toEqual([
        {
          ruleCode: 'DRAIN_ACCOUNT',
          score: 80,
          status: 'open',
          reviewedBy: null,
        },
        {
          ruleCode: 'HIGH_VELOCITY',
          score: 50,
          status: 'open',
          reviewedBy: null,
        },
        {
          ruleCode: 'LARGE_AMOUNT',
          score: 60,
          status: 'open',
          reviewedBy: null,
        },
        {
          ruleCode: 'NEW_PAYEE_LARGE',
          score: 70,
          status: 'open',
          reviewedBy: null,
        },
      ]);
      // Dịch vụ chấm điểm nhận đủ 12 đặc trưng, không có thông tin định danh
      const [[features]] = scorer.score.mock.calls as unknown as [
        [Record<string, number>],
      ];
      expect(Object.keys(features)).toHaveLength(12);
      expect(features).not.toHaveProperty('transactionId');
    });
  });

  it('3. xử lý lại cùng sự kiện không tạo cảnh báo trùng', async () => {
    await inRollback(async (m) => {
      const event = await suspiciousTransfer(m);

      await handler(m, event);
      await handler(m, event);

      expect(await flagsOf(m, event.transactionId)).toHaveLength(4);
    });
  });

  it('4. giao dịch bình thường không ghi cảnh báo nào', async () => {
    await inRollback(async (m) => {
      const event = await normalTransfer(m);

      await handler(m, event);

      expect(await flagsOf(m, event.transactionId)).toEqual([]);
    });
  });

  it('5. dịch vụ chấm điểm báo bất thường thì thêm ML_ANOMALY, điểm nhân 100 và làm tròn', async () => {
    modelResult = { score: 0.816, isAnomaly: true, modelVersion: 'if-test' };
    await inRollback(async (m) => {
      const event = await normalTransfer(m);

      await handler(m, event);

      expect(await flagsOf(m, event.transactionId)).toEqual([
        { ruleCode: 'ML_ANOMALY', score: 82, status: 'open', reviewedBy: null },
      ]);
    });
  });

  it('6. dịch vụ chấm điểm trả điểm nhưng không bất thường thì không thêm ML_ANOMALY', async () => {
    modelResult = { score: 0.4, isAnomaly: false, modelVersion: 'if-test' };
    await inRollback(async (m) => {
      const event = await suspiciousTransfer(m);

      await handler(m, event);

      const codes = (await flagsOf(m, event.transactionId)).map(
        (f) => f.ruleCode,
      );
      expect(codes).not.toContain('ML_ANOMALY');
      expect(codes).toHaveLength(4);
    });
  });

  it('7. không tìm thấy chuyển khoản completed thì ném lỗi để worker thử lại', async () => {
    await inRollback(async (m) => {
      const [a, b] = [await createAccount(m), await createAccount(m)];
      const failed = await insertTransaction(m, a, b, '1000.00', '0', {
        status: 'failed',
      });

      for (const id of [failed, randomUUID()]) {
        await expect(handler(m, payload(id, a, b, '1000.00'))).rejects.toThrow(
          `Không tìm thấy chuyển khoản completed ${id}`,
        );
      }
    });
  });
});
