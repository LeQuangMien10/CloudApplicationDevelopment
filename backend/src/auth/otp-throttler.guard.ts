import { Injectable } from '@nestjs/common';
import { RateLimitedGuard } from '../common/throttling/rate-limited.guard.js';

/**
 * F11: 429 RATE_LIMITED cho luồng xin mã OTP. Throttler v6 áp TẤT CẢ track của
 * module cho guard này; việc chọn tracker từng track nằm ở decorator @Throttler
 * trên route (metadata THROTTLER_TRACKER + tên track): otp-ip giữ tracker mặc
 * định (IP), otp-phone được đặt tracker riêng theo SĐT đã chuẩn hóa.
 */
@Injectable()
export class OtpThrottlerGuard extends RateLimitedGuard {}
