/** Token inject ScheduledJobsConfig. Test thay bằng overrideProvider(...).useValue(...). */
export const SCHEDULED_JOBS_CONFIG = 'SCHEDULED_JOBS_CONFIG';

/** Cấu hình các job định kỳ chạy trong worker (F7). Đọc từ biến môi trường, xem .env.example. */
export interface ScheduledJobsConfig {
  /** false thì worker chỉ xử lý outbox, không chạy job định kỳ */
  enabled: boolean;
  /** Giờ chạy đối soát mỗi ngày theo UTC, tính bằng phút kể từ 00:00 */
  reconciliationAtUtcMinutes: number;
  /** Khoảng cách giữa hai lần quét giao dịch treo */
  stuckScanIntervalMs: number;
}

const DEFAULTS: ScheduledJobsConfig = {
  enabled: true,
  // 19:00 UTC là 02:00 giờ Việt Nam, lúc ít giao dịch
  reconciliationAtUtcMinutes: 19 * 60,
  stuckScanIntervalMs: 5 * 60 * 1000,
};

/** Đối soát định kỳ gần nhất cũ hơn mức này thì worker chạy bù ngay khi khởi động. */
export const RECONCILIATION_CATCH_UP_MS = 24 * 60 * 60 * 1000;

/**
 * Đọc cấu hình, thiếu biến nào thì dùng mặc định.
 * Giá trị sai thì ném lỗi ngay khi khởi động, giống cấu hình outbox.
 */
export function loadScheduledJobsConfig(
  env: NodeJS.ProcessEnv = process.env,
): ScheduledJobsConfig {
  return {
    enabled: readBoolean(env, 'SCHEDULED_JOBS_ENABLED', DEFAULTS.enabled),
    reconciliationAtUtcMinutes: readTimeOfDay(
      env,
      'RECONCILIATION_DAILY_AT_UTC',
      DEFAULTS.reconciliationAtUtcMinutes,
    ),
    stuckScanIntervalMs: readPositiveInt(
      env,
      'STUCK_SCAN_INTERVAL_MS',
      DEFAULTS.stuckScanIntervalMs,
    ),
  };
}

/** Số ms từ now đến lần chạy kế tiếp lúc atUtcMinutes (UTC). Đúng lúc đó thì hẹn sang ngày sau. */
export function msUntilNextDailyRun(now: Date, atUtcMinutes: number): number {
  const next = new Date(now);
  next.setUTCHours(Math.floor(atUtcMinutes / 60), atUtcMinutes % 60, 0, 0);
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next.getTime() - now.getTime();
}

/** Chưa có đối soát định kỳ nào, hoặc lần gần nhất quá 24 giờ (worker tắt lúc đến giờ chạy). */
export function needsReconciliationCatchUp(
  lastScheduledRunAt: Date | null,
  now: Date,
): boolean {
  return (
    lastScheduledRunAt === null ||
    now.getTime() - lastScheduledRunAt.getTime() > RECONCILIATION_CATCH_UP_MS
  );
}

function readBoolean(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: boolean,
): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new Error(`${name} phải là true hoặc false, nhận "${raw}"`);
}

function readTimeOfDay(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(raw);
  if (!match) {
    throw new Error(
      `${name} phải có dạng HH:MM (00:00 đến 23:59), nhận "${raw}"`,
    );
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

function readPositiveInt(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!/^[1-9]\d*$/.test(raw)) {
    throw new Error(`${name} phải là số nguyên dương, nhận "${raw}"`);
  }
  return Number(raw);
}
