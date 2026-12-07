import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type { MockInstance } from 'vitest';
import { buildDataSourceOptions } from '../src/database/typeorm.config.js';
import { FRAUD_FEATURE_NAMES } from '../src/fraud/fraud-features.service.js';
import {
  DisabledFraudScorer,
  FRAUD_SCORER,
  HttpFraudScorer,
  SCORING_MAX_FAILURES,
  SCORING_TIMEOUT_MS,
} from '../src/fraud/fraud-scorer.js';
import { FraudWorkerModule } from '../src/fraud/fraud-worker.module.js';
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
 * Handler F6 gọi dịch vụ chấm điểm qua HTTP thật (docs/phase2/ai.md mục 2, 7, bước 5 ở mục 12).
 *
 * Dịch vụ là server giả bằng node:http, để CI không cần container Python. Scorer do
 * createFraudScorer tạo từ SCORING_URL như khi worker chạy thật, không override FRAUD_SCORER.
 * Hợp đồng của dịch vụ (422 khi thừa trường, số dạng chuỗi) đã có test ở ai/tests/test_service.py.
 *
 * Handler không ném lỗi nghĩa là worker đánh dấu sự kiện done. Như ở fraud-handler.e2e-spec.ts,
 * chạy handler lấy từ registry chứ không qua processor, để không đụng sự kiện thật trên DB dev.
 */

type Mode = 'anomaly' | 'normal' | 'reject' | 'hang';

/** Dịch vụ chấm điểm giả. mode quyết định cách trả lời, requests ghi lại mọi lần gọi. */
class FakeScoringService {
  mode: Mode = 'normal';
  readonly requests: {
    method?: string;
    url?: string;
    contentType?: string;
    body: unknown;
  }[] = [];
  private readonly server: Server = createServer((req, res) => {
    void readBody(req).then((body) => {
      this.requests.push({
        method: req.method,
        url: req.url,
        contentType: req.headers['content-type'],
        body,
      });
      if (this.mode === 'hang') return; // không trả lời, worker phải tự hủy
      const [status, payload] = {
        anomaly: [
          200,
          {
            score: 0.873,
            threshold: 0.62,
            isAnomaly: true,
            modelVersion: 'if-e2e',
          },
        ],
        normal: [
          200,
          {
            score: 0.21,
            threshold: 0.62,
            isAnomaly: false,
            modelVersion: 'if-e2e',
          },
        ],
        reject: [
          422,
          { detail: [{ type: 'extra_forbidden', loc: ['body', 'x'] }] },
        ],
      }[this.mode] as [number, unknown];
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
  });

  async start(): Promise<string> {
    await new Promise<void>((resolve) =>
      this.server.listen(0, '127.0.0.1', resolve),
    );
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

/** Địa chỉ không có gì lắng nghe: mở một cổng ngẫu nhiên rồi đóng lại */
async function closedUrl(): Promise<string> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}

/** Dựng FraudWorkerModule với SCORING_URL đã cho, giống worker đọc biến môi trường lúc khởi động */
async function createWorker(scoringUrl: string) {
  const previous = process.env.SCORING_URL;
  // ConfigModule không ghi đè biến đã có, nên giá trị này thắng SCORING_URL trong .env
  process.env.SCORING_URL = scoringUrl;
  try {
    const moduleRef = await Test.createTestingModule({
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
    }).compile();
    await moduleRef.init();
    return {
      moduleRef,
      dataSource: moduleRef.get(DataSource),
      handler: moduleRef
        .get(OutboxHandlerRegistry)
        .get(OutboxEventType.TRANSFER_COMPLETED)!,
    };
  } finally {
    if (previous === undefined) delete process.env.SCORING_URL;
    else process.env.SCORING_URL = previous;
  }
}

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

/** A chuyển 200.000 cho người nhận quen C, lịch sử bình thường: không trúng luật nào */
async function normalTransfer(m: EntityManager) {
  const [a, c] = [await createAccount(m), await createAccount(m)];
  for (const offset of ['-1 day', '-5 days', '-9 days']) {
    await insertTransaction(m, a, c, '150000.00', offset);
  }
  const id = await insertScoredTransfer(m, a, c, '200000.00', '5000000.00');
  return payload(id, a, c, '200000.00');
}

/** A chưa có lịch sử chuyển 25.000.000 cho người nhận mới B, còn 100.000.000: chỉ trúng NEW_PAYEE_LARGE */
async function newPayeeTransfer(m: EntityManager) {
  const [a, b] = [await createAccount(m), await createAccount(m)];
  const id = await insertScoredTransfer(m, a, b, '25000000.00', '100000000.00');
  return payload(id, a, b, '25000000.00');
}

const flagsOf = async (m: EntityManager, transactionId: string) =>
  (
    (await m.query(
      `SELECT rule_code AS "ruleCode", score FROM fraud_flags
       WHERE transaction_id = $1 ORDER BY rule_code`,
      [transactionId],
    )) as { ruleCode: string; score: number }[]
  ).map((f) => `${f.ruleCode}:${f.score}`);

describe('Handler F6 gọi dịch vụ chấm điểm qua HTTP (e2e)', () => {
  describe('dịch vụ đang chạy', () => {
    const service = new FakeScoringService();
    let moduleRef: TestingModule;
    let dataSource: DataSource;
    let handler: OutboxHandler<OutboxEventType.TRANSFER_COMPLETED>;

    beforeAll(async () => {
      ({ moduleRef, dataSource, handler } = await createWorker(
        await service.start(),
      ));
    });

    afterAll(async () => {
      await moduleRef.close();
      await service.stop();
    });

    beforeEach(() => {
      service.requests.length = 0;
    });

    const inRollback = (fn: (m: EntityManager) => Promise<void>) =>
      runInRollback(dataSource, fn);

    it('1. SCORING_URL có giá trị thì worker dùng HttpFraudScorer', () => {
      expect(moduleRef.get(FRAUD_SCORER)).toBeInstanceOf(HttpFraudScorer);
    });

    it('2. dịch vụ báo bất thường thì ghi ML_ANOMALY với điểm round(score × 100)', async () => {
      service.mode = 'anomaly';
      await inRollback(async (m) => {
        const event = await normalTransfer(m);

        await handler(m, event);

        expect(await flagsOf(m, event.transactionId)).toEqual([
          'ML_ANOMALY:87',
        ]);
      });
    });

    it('3. body gửi đi là đúng 12 đặc trưng tính từ SQL, toàn số, không có thông tin định danh', async () => {
      service.mode = 'normal';
      await inRollback(async (m) => {
        const event = await normalTransfer(m);

        await handler(m, event);
      });

      expect(service.requests).toHaveLength(1);
      const [{ method, url, contentType, body }] = service.requests;
      expect(method).toBe('POST');
      expect(url).toBe('/score');
      expect(contentType).toBe('application/json');
      // Driver pg trả bigint, numeric dạng chuỗi: thiếu một phép ép ::int là dịch vụ trả 422
      expect(Object.keys(body as object)).toEqual([...FRAUD_FEATURE_NAMES]);
      for (const [name, value] of Object.entries(body as object)) {
        expect(Number.isFinite(value), name).toBe(true);
      }
    });

    it('4. dịch vụ báo không bất thường thì chỉ có cờ của luật', async () => {
      service.mode = 'normal';
      await inRollback(async (m) => {
        const event = await newPayeeTransfer(m);

        await handler(m, event);

        expect(await flagsOf(m, event.transactionId)).toEqual([
          'NEW_PAYEE_LARGE:70',
        ]);
      });
    });

    it('5. dịch vụ trả 422 thì handler không ném lỗi, vẫn ghi cờ của luật', async () => {
      service.mode = 'reject';
      await inRollback(async (m) => {
        const event = await newPayeeTransfer(m);

        await expect(handler(m, event)).resolves.toBeUndefined();

        expect(await flagsOf(m, event.transactionId)).toEqual([
          'NEW_PAYEE_LARGE:70',
        ]);
      });
      expect(service.requests).toHaveLength(1);
    });

    it('6. dịch vụ treo thì hủy sau 300 ms, handler không ném lỗi, vẫn ghi cờ của luật', async () => {
      service.mode = 'hang';
      await inRollback(async (m) => {
        const event = await newPayeeTransfer(m);
        const started = performance.now();

        await expect(handler(m, event)).resolves.toBeUndefined();

        expect(performance.now() - started).toBeGreaterThanOrEqual(
          SCORING_TIMEOUT_MS - 10,
        );
        expect(performance.now() - started).toBeLessThan(2000);
        expect(await flagsOf(m, event.transactionId)).toEqual([
          'NEW_PAYEE_LARGE:70',
        ]);
      });
      expect(service.requests).toHaveLength(1);
    });
  });

  describe('dịch vụ tắt', () => {
    let moduleRef: TestingModule;
    let dataSource: DataSource;
    let handler: OutboxHandler<OutboxEventType.TRANSFER_COMPLETED>;
    let fetchSpy: MockInstance<typeof fetch>;

    beforeAll(async () => {
      // Theo dõi fetch thật. Đặt trước khi tạo scorer vì scorer giữ tham chiếu fetch lúc khởi tạo
      fetchSpy = vi.spyOn(globalThis, 'fetch');
      ({ moduleRef, dataSource, handler } = await createWorker(
        await closedUrl(),
      ));
    });

    afterAll(async () => {
      fetchSpy.mockRestore();
      await moduleRef.close();
    });

    it('7. handler không ném lỗi, vẫn gắn cờ bằng luật, kể cả khi bộ ngắt mạch đã mở', async () => {
      // 6 sự kiện: 5 lần đầu gọi lỗi, lần thứ 6 bộ ngắt mạch đã mở, không gọi nữa
      for (let i = 0; i < 6; i++) {
        await runInRollback(dataSource, async (m) => {
          const event = await newPayeeTransfer(m);

          await expect(handler(m, event)).resolves.toBeUndefined();

          expect(await flagsOf(m, event.transactionId)).toEqual([
            'NEW_PAYEE_LARGE:70',
          ]);
        });
      }
      expect(fetchSpy).toHaveBeenCalledTimes(SCORING_MAX_FAILURES);
    });
  });

  describe('SCORING_URL để trống', () => {
    let moduleRef: TestingModule;
    let dataSource: DataSource;
    let handler: OutboxHandler<OutboxEventType.TRANSFER_COMPLETED>;

    beforeAll(async () => {
      ({ moduleRef, dataSource, handler } = await createWorker(''));
    });

    afterAll(async () => {
      await moduleRef.close();
    });

    it('8. không gọi dịch vụ, chỉ gắn cờ bằng luật', async () => {
      expect(moduleRef.get(FRAUD_SCORER)).toBeInstanceOf(DisabledFraudScorer);
      await runInRollback(dataSource, async (m) => {
        const event = await newPayeeTransfer(m);

        await handler(m, event);

        expect(await flagsOf(m, event.transactionId)).toEqual([
          'NEW_PAYEE_LARGE:70',
        ]);
      });
    });
  });
});
