import { Module } from '@nestjs/common';
import { ReconciliationModule } from '../reconciliation/reconciliation.module.js';
import {
  loadScheduledJobsConfig,
  SCHEDULED_JOBS_CONFIG,
} from './scheduled-jobs.config.js';
import { ScheduledJobsRunner } from './scheduled-jobs.runner.js';

/**
 * Job định kỳ của worker (F7): đối soát mỗi ngày, quét giao dịch treo mỗi 5 phút.
 * ScheduledJobsRunner không tự chạy, worker.ts gọi start() sau khi app đã init.
 */
@Module({
  imports: [ReconciliationModule],
  providers: [
    ScheduledJobsRunner,
    {
      provide: SCHEDULED_JOBS_CONFIG,
      useFactory: () => loadScheduledJobsConfig(),
    },
  ],
  exports: [ScheduledJobsRunner],
})
export class ScheduledJobsModule {}
