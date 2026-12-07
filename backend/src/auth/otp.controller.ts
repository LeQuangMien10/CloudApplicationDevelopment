import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { getRequestContext } from '../common/request-context.js';
import {
  OtpRequestDto,
  OtpRequestResponseDto,
} from './dto/auth.dto.js';
import { OtpThrottlerGuard } from './otp-throttler.guard.js';
import { OtpService } from './otp.service.js';

/** Phụ trách: TV2 Châu Anh — bước 1 của đăng ký bằng SĐT (F11).
 * Throttle IP ở guard (track otp-ip); cooldown 60 giây theo SĐT kiểm tra
 * trong `otp_codes` ngay trong `OtpService.request` — sống qua restart,
 * chạy nhiều backend dùng chung một cửa sổ, và SĐT được chuẩn hóa trước
 * khi truy vấn nên 0901234567 và +84901234567 là một key. */
@ApiTags('auth')
@Controller('auth')
export class OtpController {
  constructor(private readonly otpService: OtpService) {}

  @Post('otp/request')
  @HttpCode(HttpStatus.OK)
  @UseGuards(OtpThrottlerGuard)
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
