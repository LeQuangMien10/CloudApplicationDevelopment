import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { getRequestContext } from '../common/request-context.js';
import { RateLimitedGuard } from '../common/throttling/rate-limited.guard.js';
import { RATE_LIMIT_TRACKS } from '../common/throttling/rate-limits.js';
import {
  OtpRequestDto,
  OtpRequestResponseDto,
} from './dto/auth.dto.js';
import { normalizePhone } from './phone.util.js';
import { OtpThrottlerGuard } from './otp-throttler.guard.js';
import { OtpService } from './otp.service.js';

/**
 * Tracker cooldown OTP theo SĐT ĐÃ CHUẨN HÓA: 0901234567 và +84901234567 phải
 * là một key, nếu không kẻ tấn công luân phiên định dạng để né cooldown. Gắn
 * riêng cho track otp-phone qua decorator @Throttler (throttler v6 áp mọi track
 * của module cho guard, tracker từng track chọn bằng metadata).
 */
function otpPhoneTracker(req: Record<string, any>): string {
  const raw = req?.body?.phone;
  const normalized = typeof raw === 'string' ? normalizePhone(raw) : null;
  return normalized ?? req.ip;
}

/** Phụ trách: TV2 Châu Anh — bước 1 của đăng ký bằng SĐT (F11). */
@ApiTags('auth')
@Controller('auth')
export class OtpController {
  constructor(private readonly otpService: OtpService) {}

  @Post('otp/request')
  @HttpCode(HttpStatus.OK)
  @UseGuards(OtpThrottlerGuard)
  // Tracker riêng cho track otp-phone; otp-ip dùng cấu hình module nguyên trạng
  @Throttle({
    [RATE_LIMIT_TRACKS.otpPhone.name]: {
      ttl: RATE_LIMIT_TRACKS.otpPhone.ttl,
      limit: RATE_LIMIT_TRACKS.otpPhone.limit,
      getTracker: otpPhoneTracker,
    },
  })
  @ApiOperation({ summary: 'Xin mã OTP đăng ký qua SMS, hạn 5 phút (F11)' })
  @ApiResponse({ status: 200, type: OtpRequestResponseDto })
  @ApiResponse({ status: 400, description: 'VALIDATION_ERROR' })
  @ApiResponse({ status: 409, description: 'PHONE_ALREADY_EXISTS' })
  @ApiResponse({
    status: 429,
    description:
      'RATE_LIMITED: vượt throttle theo IP (mặc định 5 lần/phút) hoặc cooldown 60 giây theo SĐT, kèm details.retryAfter',
  })
  requestOtp(@Body() dto: OtpRequestDto): Promise<OtpRequestResponseDto> {
    return this.otpService.request(dto.phone, getRequestContext()?.ip ?? null);
  }
}
