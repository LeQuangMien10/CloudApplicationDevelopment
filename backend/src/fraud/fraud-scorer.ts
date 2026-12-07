import { Logger } from '@nestjs/common';
import {
  FRAUD_FEATURE_NAMES,
  type FraudFeatures,
} from './fraud-features.service.js';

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

/** Thời gian chờ tối đa mỗi lần gọi POST /score (ai.md mục 7) */
export const SCORING_TIMEOUT_MS = 300;
/** Lỗi liên tiếp từng này lần thì ngừng gọi dịch vụ (ai.md mục 2) */
export const SCORING_MAX_FAILURES = 5;
/** Thời gian ngừng gọi sau khi bộ ngắt mạch mở */
export const SCORING_OPEN_MS = 30_000;

type ScorerLogger = Pick<Logger, 'log' | 'warn' | 'error'>;

/**
 * Phụ trách: TV3 Nhật. Gọi POST /score của dịch vụ chấm điểm (ai.md mục 2, 7).
 *
 * - Body có đúng 12 trường của FRAUD_FEATURE_NAMES, giá trị là số. Dịch vụ trả 422 khi thừa
 *   trường hoặc gặp số dạng chuỗi, nên chỉ lấy đúng các tên này, không gửi nguyên object.
 * - Timeout 300 ms, không thử lại trong cùng sự kiện.
 * - Lỗi mạng, timeout, mọi mã khác 2xx trừ 422, và response sai định dạng đều tính là dịch vụ
 *   lỗi. 422 là lỗi lập trình phía worker (đặc trưng tính sai): ghi log error, không tính cho
 *   bộ ngắt mạch, vì dịch vụ vẫn chạy bình thường.
 * - Bộ ngắt mạch: lỗi liên tiếp 5 lần thì ngừng gọi 30 giây, chỉ ghi log một lần lúc mở. Hết
 *   30 giây thì thử một lần: thành công thì đóng, lỗi thì mở lại. Trạng thái giữ trong bộ nhớ
 *   của worker. Worker xử lý từng sự kiện một nên không cần khóa.
 */
export class HttpFraudScorer implements FraudScorer {
  private failures = 0;
  private openUntil = 0;

  constructor(
    private readonly scoreUrl: URL,
    private readonly logger: ScorerLogger,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async score(features: FraudFeatures): Promise<FraudModelScore | null> {
    if (this.now() < this.openUntil) return null;

    const body = toRequestBody(features);
    if (typeof body === 'string') {
      this.logger.error(`Không gọi dịch vụ chấm điểm: ${body}`);
      return null;
    }

    let response: Response;
    try {
      response = await this.fetchFn(this.scoreUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(SCORING_TIMEOUT_MS),
      });
    } catch (err) {
      return this.fail(describeError(err));
    }

    if (response.status === 422) {
      const detail = await readJson(response);
      this.logger.error(
        `Dịch vụ chấm điểm từ chối đặc trưng (422), cần sửa phía worker: ${JSON.stringify(detail)}`,
      );
      return null;
    }
    if (!response.ok) return this.fail(`HTTP ${response.status}`);

    const result = parseScore(await readJson(response));
    if (!result) return this.fail('response sai định dạng');

    if (this.failures >= SCORING_MAX_FAILURES) {
      this.logger.log('Dịch vụ chấm điểm hoạt động lại, đóng bộ ngắt mạch');
    }
    this.failures = 0;
    return result;
  }

  private fail(reason: string): null {
    this.failures += 1;
    if (this.failures < SCORING_MAX_FAILURES) {
      this.logger.warn(
        `scoring_unavailable: ${reason} (lỗi liên tiếp ${this.failures}/${SCORING_MAX_FAILURES}), chỉ dùng luật`,
      );
    } else {
      // Mở lần đầu hoặc mở lại sau lần thử lỗi: mỗi lần mở chỉ một dòng log
      this.openUntil = this.now() + SCORING_OPEN_MS;
      this.logger.warn(
        `scoring_unavailable: ${reason}. Lỗi liên tiếp ${this.failures} lần, ngừng gọi dịch vụ chấm điểm ${SCORING_OPEN_MS / 1000} giây, chỉ dùng luật`,
      );
    }
    return null;
  }
}

/** Đúng 12 trường theo FRAUD_FEATURE_NAMES. Trả chuỗi mô tả lỗi nếu có giá trị không phải số. */
function toRequestBody(
  features: FraudFeatures,
): Record<string, number> | string {
  const body: Record<string, number> = {};
  for (const name of FRAUD_FEATURE_NAMES) {
    const value: unknown = features[name];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return `đặc trưng ${name} không phải số hữu hạn (${typeof value} ${String(value)})`;
    }
    body[name] = value;
  }
  return body;
}

/** Đọc JSON của response, lỗi (kể cả hết thời gian khi đang đọc) thì trả undefined. */
async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function parseScore(data: unknown): FraudModelScore | null {
  if (typeof data !== 'object' || data === null) return null;
  const { score, isAnomaly, modelVersion } = data as Record<string, unknown>;
  if (
    typeof score !== 'number' ||
    !Number.isFinite(score) ||
    score < 0 ||
    score > 1 ||
    typeof isAnomaly !== 'boolean' ||
    typeof modelVersion !== 'string' ||
    modelVersion === ''
  ) {
    return null;
  }
  return { score, isAnomaly, modelVersion };
}

function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  if (err.name === 'TimeoutError') {
    return `quá ${SCORING_TIMEOUT_MS} ms`;
  }
  // fetch của Node báo lỗi mạng bằng TypeError('fetch failed'), mã lỗi nằm ở cause
  const code = (err.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? `${err.message} (${code})` : err.message;
}

/**
 * Chọn scorer theo SCORING_URL, cảnh báo một lần lúc khởi động, không ghi log cho từng sự kiện.
 * - Để trống: không gọi dịch vụ, handler chỉ dùng luật.
 * - Có giá trị: gọi `${SCORING_URL}/score`. URL sai thì ném lỗi ngay khi khởi động, không lặng
 *   lẽ chỉ dùng luật, để cấu hình sai trên server bị phát hiện sớm.
 */
export function createFraudScorer(
  env: NodeJS.ProcessEnv = process.env,
  logger: ScorerLogger = new Logger('FraudScorer'),
): FraudScorer {
  const raw = env.SCORING_URL?.trim();
  if (!raw) {
    logger.warn(
      'SCORING_URL để trống, chỉ dùng luật, không gọi dịch vụ chấm điểm',
    );
    return new DisabledFraudScorer();
  }

  let base: URL;
  try {
    base = new URL(raw);
  } catch {
    throw new Error(`SCORING_URL không phải URL hợp lệ: ${raw}`);
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') {
    throw new Error(`SCORING_URL phải dùng http hoặc https: ${raw}`);
  }
  // Giữ đường dẫn có sẵn: http://host/ai thành http://host/ai/score
  const scoreUrl = new URL(`${base.href.replace(/\/+$/, '')}/score`);
  logger.log(`Gọi dịch vụ chấm điểm tại ${scoreUrl.href}`);
  return new HttpFraudScorer(scoreUrl, logger);
}
