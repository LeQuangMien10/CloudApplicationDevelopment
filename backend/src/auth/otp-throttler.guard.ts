import { Injectable } from '@nestjs/common';
import { RateLimitedGuard } from '../common/throttling/rate-limited.guard.js';

/**
 * F11: 429 RATE_LIMITED cho luồng xin mã OTP, áp track otp-ip (mặc định 5
 * lần/phút theo IP, RATE_LIMIT_OTP_PER_MIN). Cooldown 60 giây theo SĐT không
 * qua throttler — OtpService.request kiểm tra trực tiếp trong otp_codes.
 */
@Injectable()
export class OtpThrottlerGuard extends RateLimitedGuard {}
