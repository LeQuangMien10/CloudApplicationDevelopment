import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { OutboxPoller } from './worker/outbox-poller.js';
import { ScheduledJobsRunner } from './worker/scheduled-jobs.runner.js';
import { WorkerModule } from './worker/worker.module.js';

/**
 * Process worker (F5): poll outbox_events và chạy handler. Không mở cổng HTTP.
 * Chạy kèm job định kỳ (F7): đối soát mỗi ngày, quét giao dịch treo mỗi 5 phút.
 *
 *   npm run start:worker
 *   node dist/worker.js
 *
 * Tắt an toàn: SIGTERM (docker stop) hoặc SIGINT (Ctrl+C) thì ngừng lấy sự kiện mới, chờ sự
 * kiện và job đang chạy xong, đóng kết nối DB rồi thoát. Nhận tín hiệu lần hai thì thoát ngay;
 * transaction đang dở bị PostgreSQL rollback, sự kiện vẫn pending và được xử lý lại sau.
 */
async function bootstrap() {
  const logger = new Logger('Worker');
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    logger: ['error', 'warn', 'log'],
  });
  const poller = app.get(OutboxPoller);
  const jobs = app.get(ScheduledJobsRunner);

  let stopping = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (stopping) {
      logger.warn(`Nhận ${signal} lần nữa, thoát ngay`);
      process.exit(1);
    }
    stopping = true;
    logger.log(`Nhận ${signal}, chờ sự kiện đang xử lý xong rồi dừng`);
    try {
      await Promise.all([poller.stop(), jobs.stop()]);
      await app.close();
      logger.log('Worker đã dừng');
    } catch (err) {
      logger.error(
        `Lỗi khi dừng worker: ${err instanceof Error ? err.message : String(err)}`,
      );
      process.exitCode = 1;
    }
  };
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => void shutdown(signal));
  }

  poller.start();
  jobs.start();
}

await bootstrap();
