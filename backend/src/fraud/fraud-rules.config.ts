import { AMOUNT_REGEX, normalizeAmount } from '../common/money.js';

/** Token inject FraudRulesConfig. Test thay bằng overrideProvider(...).useValue(...). */
export const FRAUD_RULES_CONFIG = 'FRAUD_RULES_CONFIG';

/**
 * Ngưỡng của 4 luật F6, xem docs/phase2/ai.md mục 5. Đọc từ biến môi trường, xem .env.example.
 * Khung thời gian của HIGH_VELOCITY cố định 5 phút theo đặc trưng tx_count_5m, không cấu hình:
 * đổi khung thì luật và model sẽ đọc hai con số khác nhau.
 */
export interface FraudRulesConfig {
  /** A. LARGE_AMOUNT: số tiền gấp ít nhất từng này lần trung bình 30 ngày */
  largeAmountRatio: number;
  /** K. LARGE_AMOUNT chỉ xét khi có ít nhất từng này giao dịch completed trong 30 ngày */
  largeAmountMinHistory: number;
  /** N. HIGH_VELOCITY: số giao dịch trong 5 phút trước (kể cả failed) đạt từng này thì gắn cờ */
  velocityMaxCount: number;
  /** M. NEW_PAYEE_LARGE: số tiền tối thiểu khi chuyển cho người nhận mới, dạng numeric(18,2) */
  newPayeeMinAmount: string;
  /** D. DRAIN_ACCOUNT: tỷ lệ số tiền trên số dư trước giao dịch, trong khoảng (0, 1] */
  drainRatio: number;
  /** D_min. DRAIN_ACCOUNT chỉ xét khi số tiền đạt mức này, dạng numeric(18,2) */
  drainMinAmount: string;
}

const DEFAULTS: FraudRulesConfig = {
  largeAmountRatio: 10,
  largeAmountMinHistory: 3,
  velocityMaxCount: 5,
  newPayeeMinAmount: '20000000.00',
  drainRatio: 0.9,
  drainMinAmount: '1000000.00',
};

/**
 * Đọc cấu hình, thiếu biến nào thì dùng mặc định.
 * Giá trị sai thì ném lỗi ngay khi worker khởi động, không lặng lẽ dùng mặc định.
 */
export function loadFraudRulesConfig(
  env: NodeJS.ProcessEnv = process.env,
): FraudRulesConfig {
  const drainRatio = readRatio(env, 'FRAUD_DRAIN_RATIO', DEFAULTS.drainRatio);
  if (drainRatio > 1) {
    throw new Error(
      `FRAUD_DRAIN_RATIO phải nằm trong khoảng (0, 1], nhận ${drainRatio}`,
    );
  }
  return {
    largeAmountRatio: readRatio(
      env,
      'FRAUD_LARGE_AMOUNT_RATIO',
      DEFAULTS.largeAmountRatio,
    ),
    largeAmountMinHistory: readPositiveInt(
      env,
      'FRAUD_LARGE_AMOUNT_MIN_HISTORY',
      DEFAULTS.largeAmountMinHistory,
    ),
    velocityMaxCount: readPositiveInt(
      env,
      'FRAUD_VELOCITY_MAX_COUNT',
      DEFAULTS.velocityMaxCount,
    ),
    newPayeeMinAmount: readAmount(
      env,
      'FRAUD_NEW_PAYEE_MIN_AMOUNT',
      DEFAULTS.newPayeeMinAmount,
    ),
    drainRatio,
    drainMinAmount: readAmount(
      env,
      'FRAUD_DRAIN_MIN_AMOUNT',
      DEFAULTS.drainMinAmount,
    ),
  };
}

function readRaw(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const raw = env[name]?.trim();
  return raw ? raw : undefined;
}

function readPositiveInt(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
): number {
  const raw = readRaw(env, name);
  if (raw === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error(`${name} phải là số nguyên dương, nhận "${raw}"`);
  }
  return Number(raw);
}

/** Số thập phân dương, ví dụ "10", "0.9". Tỷ lệ so với đặc trưng dạng số thực nên dùng number. */
function readRatio(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
): number {
  const raw = readRaw(env, name);
  if (raw === undefined) return fallback;
  if (!/^\d+(\.\d+)?$/.test(raw) || Number(raw) <= 0) {
    throw new Error(`${name} phải là số dương, nhận "${raw}"`);
  }
  return Number(raw);
}

/** Số tiền giữ dạng string numeric(18,2) theo quy ước tiền, không đổi sang number. */
function readAmount(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: string,
): string {
  const raw = readRaw(env, name);
  if (raw === undefined) return fallback;
  if (!AMOUNT_REGEX.test(raw)) {
    throw new Error(
      `${name} phải là số tiền dương, tối đa 2 chữ số thập phân, nhận "${raw}"`,
    );
  }
  return normalizeAmount(raw);
}
