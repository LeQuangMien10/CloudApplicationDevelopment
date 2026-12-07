import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';
import type { StringValue } from 'ms';
import { AccountsModule } from '../accounts/accounts.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { RATE_LIMIT_TRACKS } from '../common/throttling/rate-limits.js';
import { UsersModule } from '../users/users.module.js';
import { LoginAttempt } from './entities/login-attempt.entity.js';
import { LoginAttemptsService } from './login-attempts.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtStrategy } from './jwt.strategy.js';
import { OtpModule } from './otp.module.js';

@Module({
  imports: [
    UsersModule,
    AccountsModule,
    AuditModule,
    PassportModule,
    OtpModule,
    TypeOrmModule.forFeature([LoginAttempt]),
    // F9: rate limit đăng nhập theo IP. F11: register dùng chung track otp-ip
    // (route tách track bằng @SkipThrottle trong auth.controller.ts)
    ThrottlerModule.forRoot([
      RATE_LIMIT_TRACKS.loginIp,
      RATE_LIMIT_TRACKS.otpIp,
    ]),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_SECRET'),
        signOptions: {
          expiresIn: (config.get<string>('JWT_EXPIRES_IN') ??
            '15m') as StringValue,
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtStrategy, LoginAttemptsService],
})
export class AuthModule {}
