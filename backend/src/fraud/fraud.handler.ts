import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  OutboxEventType,
  type TransferCompletedPayload,
} from '../outbox/entities/outbox-event.entity.js';
import { OutboxHandlerRegistry } from '../worker/outbox-handler.registry.js';
import { FraudFlag, FraudRuleCode } from './entities/fraud-flag.entity.js';
import { FraudFeaturesService } from './fraud-features.service.js';
import {
  FRAUD_RULES_CONFIG,
  type FraudRulesConfig,
} from './fraud-rules.config.js';
import { evaluateFraudRules } from './fraud-rules.js';
import { FRAUD_SCORER, type FraudScorer } from './fraud-scorer.js';

/**
 * Phụ trách: TV3 Nhật. Handler TRANSFER_COMPLETED của worker (F6, docs/phase2/ai.md mục 2).
 *
 * Tính đặc trưng bằng SQL, chấm 4 luật, hỏi dịch vụ chấm điểm nếu có, rồi ghi fraud_flags cho
 * mỗi luật trúng. Chạy trong transaction của worker nên cảnh báo và trạng thái done của sự kiện
 * commit cùng nhau. Chỉ gắn cờ, không chặn hay hoàn tác giao dịch.
 */
@Injectable()
export class FraudHandler implements OnModuleInit {
  private readonly logger = new Logger(FraudHandler.name);

  constructor(
    private readonly registry: OutboxHandlerRegistry,
    private readonly features: FraudFeaturesService,
    @Inject(FRAUD_RULES_CONFIG)
    private readonly config: FraudRulesConfig,
    @Inject(FRAUD_SCORER)
    private readonly scorer: FraudScorer,
  ) {}

  onModuleInit() {
    this.registry.register(
      OutboxEventType.TRANSFER_COMPLETED,
      (manager, payload) => this.handle(manager, payload),
    );
  }

  async handle(
    manager: EntityManager,
    { transactionId }: TransferCompletedPayload,
  ): Promise<void> {
    const featureSet = await this.features.compute(manager, transactionId);
    if (!featureSet) {
      // Sự kiện chỉ ghi cho chuyển khoản completed, không tìm thấy là dữ liệu sai.
      // Ném lỗi để worker thử lại rồi đánh dấu failed, giữ last_error để kiểm tra.
      throw new Error(
        `Không tìm thấy chuyển khoản completed ${transactionId} để chấm luật`,
      );
    }

    const flags: { ruleCode: FraudRuleCode; score: number }[] =
      evaluateFraudRules(featureSet, this.config);
    const startedAt = performance.now();
    const model = await this.scorer.score(featureSet.features);
    if (model) {
      // Giám sát (ai.md mục 10): không log thông tin định danh ngoài transactionId
      this.logger.log(
        `Chấm điểm giao dịch ${transactionId}: model ${model.modelVersion}, score ${model.score.toFixed(4)}, ${Math.round(performance.now() - startedAt)} ms`,
      );
    }
    if (model?.isAnomaly) {
      flags.push({
        ruleCode: FraudRuleCode.ML_ANOMALY,
        score: Math.round(model.score * 100),
      });
    }
    if (flags.length === 0) return;

    // Xử lý lại sự kiện không tạo cảnh báo trùng nhờ UNIQUE (transaction_id, rule_code)
    await manager
      .createQueryBuilder()
      .insert()
      .into(FraudFlag)
      .values(flags.map((flag) => ({ transactionId, ...flag })))
      .orIgnore()
      .execute();

    this.logger.log(
      `Gắn cờ giao dịch ${transactionId}: ${flags.map((f) => f.ruleCode).join(', ')}`,
    );
  }
}
