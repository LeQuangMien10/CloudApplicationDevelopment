import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuditModule } from '../audit/audit.module.js';
import { RATE_LIMIT_TRACKS } from '../common/throttling/rate-limits.js';
import { SmsModule } from '../common/sms/sms.module.js';
import { UsersModule } from '../users/users.module.js';
import { OtpCode } from './entities/otp-code.entity.js';
import { OtpController } from './otp.controller.js';
import { OtpService } from './otp.service.js';

/**
 * F11: module riêng cho luồng OTP — mỗi module một bộ track throttler (pattern
 * transactions.module.ts) để track otp-ip/otp-phone không áp lên /auth/login.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([OtpCode]),
    SmsModule,
    UsersModule,
    AuditModule,
    ThrottlerModule.forRoot([
      RATE_LIMIT_TRACKS.otpIp,
      RATE_LIMIT_TRACKS.otpPhone,
    ]),
  ],
  controllers: [OtpController],
  providers: [OtpService],
  exports: [OtpService],
})
export class OtpModule {}
