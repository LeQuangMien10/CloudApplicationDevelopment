import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module.js';
import { FraudFlagsService } from './fraud-flags.service.js';
import { OperatorFraudFlagsController } from './operator-fraud-flags.controller.js';

/**
 * Phần F6 chạy trong backend: API cho operator, auditor, admin xem và xử lý cảnh báo.
 * Không import FraudWorkerModule: process API không đăng ký handler của worker.
 */
@Module({
  imports: [AuditModule],
  controllers: [OperatorFraudFlagsController],
  providers: [FraudFlagsService],
})
export class FraudModule {}
