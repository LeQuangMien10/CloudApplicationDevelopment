import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { buildDataSourceOptions } from '../database/typeorm.config.js';
import { FraudWorkerModule } from '../fraud/fraud-worker.module.js';
import { OutboxWorkerModule } from './outbox-worker.module.js';
import { ScheduledJobsModule } from './scheduled-jobs.module.js';

/**
 * Module gốc của process worker (worker.ts). Không có HTTP, không dùng AppModule để worker
 * không kéo theo controller, auth và các module chỉ API cần.
 * Kết nối DB bằng user của app (bank_app), như backend.
 * Module có handler outbox thêm vào imports ở đây, ví dụ FraudWorkerModule (F6).
 */
@Module({
  imports: [
    // Đọc .env ở thư mục backend, sau đó ở thư mục gốc repo
    ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env', '../.env'] }),
    TypeOrmModule.forRootAsync({ useFactory: () => buildDataSourceOptions() }),
    OutboxWorkerModule,
    FraudWorkerModule,
    ScheduledJobsModule,
  ],
})
export class WorkerModule {}
