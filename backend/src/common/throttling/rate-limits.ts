import { parsePositiveInt } from './env-limits.js';

/** Một track throttler. Module đưa track cần thiết vào ThrottlerModule.forRoot([...]). */
export interface ThrottlerTrack {
  name: string;
  ttl: number;
  limit: () => number;
}

/**
 * Mọi ngưỡng rate limit của hệ thống khai báo ở đây (F9; F11 thêm otpIp, otpPhone).
 * limit là hàm để đọc env lúc request, không lúc import — e2e đặt env trong beforeAll.
 */
export const RATE_LIMIT_TRACKS = {
  loginIp: {
    name: 'login-ip',
    ttl: 60_000,
    limit: () => parsePositiveInt(process.env.RATE_LIMIT_LOGIN_PER_MIN, 5),
  },
  transferUser: {
    name: 'transfer-user',
    ttl: 60_000,
    limit: () => parsePositiveInt(process.env.RATE_LIMIT_TRANSFER_PER_MIN, 30),
  },
  // F11: xin mã OTP và đăng ký theo IP — cooldown theo SĐT kiểm tra trong
  // DB (OtpService), không dùng track throttler
  otpIp: {
    name: 'otp-ip',
    ttl: 60_000,
    limit: () => parsePositiveInt(process.env.RATE_LIMIT_OTP_PER_MIN, 5),
  },
} satisfies Record<string, ThrottlerTrack>;
