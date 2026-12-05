import { Module } from '@nestjs/common';
import { OutboxWorkerModule } from '../worker/outbox-worker.module.js';
import { FraudFeaturesService } from './fraud-features.service.js';
import {
  FRAUD_RULES_CONFIG,
  loadFraudRulesConfig,
} from './fraud-rules.config.js';
import { createFraudScorer, FRAUD_SCORER } from './fraud-scorer.js';
import { FraudHandler } from './fraud.handler.js';

/**
 * Phần F6 chạy trong worker: FraudHandler đăng ký handler TRANSFER_COMPLETED khi module init.
 * Chỉ WorkerModule import module này. API của operator (PR sau) dùng module riêng trong
 * AppModule, để process backend không đăng ký handler của worker.
 */
@Module({
  imports: [OutboxWorkerModule],
  providers: [
    FraudFeaturesService,
    FraudHandler,
    {
      provide: FRAUD_RULES_CONFIG,
      useFactory: () => loadFraudRulesConfig(),
    },
    {
      provide: FRAUD_SCORER,
      useFactory: () => createFraudScorer(),
    },
  ],
})
export class FraudWorkerModule {}
