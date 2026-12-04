import { Logger } from '@nestjs/common';
import type { FraudFeatures } from './fraud-features.service.js';

/** Token inject FraudScorer. Test thay bằng overrideProvider(...).useValue(...). */
export const FRAUD_SCORER = 'FRAUD_SCORER';

/** Kết quả của dịch vụ chấm điểm (docs/phase2/ai.md mục 7). */
export interface FraudModelScore {
  /** Điểm rủi ro 0 đến 1, càng cao càng bất thường */
  score: number;
  isAnomaly: boolean;
  modelVersion: string;
}

/**
 * Chỗ cắm dịch vụ chấm điểm Isolation Forest vào handler F6.
 *
 * Quy ước: **không bao giờ ném lỗi.** Dịch vụ lỗi, quá thời gian, sai định dạng hoặc không bật
 * thì trả null, handler chỉ dùng luật (ai.md mục 2). Ném lỗi sẽ làm worker thử lại cả sự kiện
 * trong khi luật vẫn chấm được.
 */
export interface FraudScorer {
  score(features: FraudFeatures): Promise<FraudModelScore | null>;
}

/** Không gọi dịch vụ nào, handler chỉ dùng luật. */
export class DisabledFraudScorer implements FraudScorer {
  score(): Promise<FraudModelScore | null> {
    return Promise.resolve(null);
  }
}

/**
 * Chọn scorer theo SCORING_URL. Hiện chỉ có nhánh không gọi dịch vụ: phần gọi HTTP, timeout
 * 300 ms và bộ ngắt mạch làm ở bước 5 của ai.md mục 12, khi dịch vụ chấm điểm đã có.
 * Cảnh báo một lần lúc khởi động, không ghi log cho từng sự kiện.
 */
export function createFraudScorer(
  env: NodeJS.ProcessEnv = process.env,
  logger = new Logger('FraudScorer'),
): FraudScorer {
  if (env.SCORING_URL?.trim()) {
    logger.warn(
      'Đã đặt SCORING_URL nhưng worker chưa hỗ trợ gọi dịch vụ chấm điểm, chỉ dùng luật',
    );
  } else {
    logger.warn(
      'SCORING_URL để trống, chỉ dùng luật, không gọi dịch vụ chấm điểm',
    );
  }
  return new DisabledFraudScorer();
}
