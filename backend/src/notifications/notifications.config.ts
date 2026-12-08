/** Token inject NotificationsConfig. Test thay bằng overrideProvider(...).useValue(...). */
export const NOTIFICATIONS_CONFIG = 'NOTIFICATIONS_CONFIG';

/** Cấu hình thông báo realtime (F13). Đọc từ biến môi trường, xem .env.example. */
export interface NotificationsConfig {
  /** Số stream SSE tối đa mỗi user, stream vượt thì 429 TOO_MANY_STREAMS */
  maxStreamsPerUser: number;
  /** Chu kỳ gửi heartbeat để proxy không cắt stream đang rảnh */
  heartbeatMs: number;
  /** Chờ trước lần kết nối lại LISTEN đầu tiên, các lần sau gấp đôi */
  reconnectBaseMs: number;
  /** Thời gian chờ tối đa giữa hai lần kết nối lại LISTEN */
  reconnectMaxMs: number;
}

const DEFAULTS: NotificationsConfig = {
  maxStreamsPerUser: 5,
  heartbeatMs: 25_000,
  reconnectBaseMs: 1000,
  reconnectMaxMs: 30_000,
};

/**
 * Đọc cấu hình, thiếu biến nào thì dùng mặc định. Giá trị sai thì ném lỗi khi khởi động,
 * giống cấu hình worker outbox, để cấu hình sai trên server bị phát hiện sớm.
 */
export function loadNotificationsConfig(
  env: NodeJS.ProcessEnv = process.env,
): NotificationsConfig {
  const config: NotificationsConfig = {
    maxStreamsPerUser: readPositiveInt(
      env,
      'NOTIFICATIONS_MAX_STREAMS_PER_USER',
      DEFAULTS.maxStreamsPerUser,
    ),
    heartbeatMs: readPositiveInt(
      env,
      'NOTIFICATIONS_HEARTBEAT_MS',
      DEFAULTS.heartbeatMs,
    ),
    reconnectBaseMs: readPositiveInt(
      env,
      'NOTIFICATIONS_RECONNECT_BASE_MS',
      DEFAULTS.reconnectBaseMs,
    ),
    reconnectMaxMs: readPositiveInt(
      env,
      'NOTIFICATIONS_RECONNECT_MAX_MS',
      DEFAULTS.reconnectMaxMs,
    ),
  };
  if (config.reconnectMaxMs < config.reconnectBaseMs) {
    throw new Error(
      `NOTIFICATIONS_RECONNECT_MAX_MS (${config.reconnectMaxMs}) phải >= NOTIFICATIONS_RECONNECT_BASE_MS (${config.reconnectBaseMs})`,
    );
  }
  return config;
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
