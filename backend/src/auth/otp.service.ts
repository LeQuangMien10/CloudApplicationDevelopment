import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { hash } from 'bcrypt';
import { randomInt } from 'crypto';
import { IsNull, Repository } from 'typeorm';
import { AuditAction } from '../audit/entities/audit-log.entity.js';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { SMS_SENDER } from '../common/sms/sms.module.js';
import type { SmsSender } from '../common/sms/sms-sender.interface.js';
import { UsersService } from '../users/users.service.js';
import { OtpCode } from './entities/otp-code.entity.js';
import { normalizePhone } from './phone.util.js';

export const OTP_LENGTH = 6;
export const OTP_TTL_SECONDS = 300;
export const OTP_MAX_ATTEMPTS = 5;

const BCRYPT_COST = 12;

/**
 * F11: sinh, gửi và xác minh mã OTP đăng ký. Mã lưu bcrypt hash trong
 * otp_codes, dùng một lần; throttle nằm ở guard (Task guards), nghiệp vụ ở đây.
 */
@Injectable()
export class OtpService {
  constructor(
    @InjectRepository(OtpCode)
    private readonly otpCodes: Repository<OtpCode>,
    @Inject(SMS_SENDER) private readonly smsSender: SmsSender,
    private readonly usersService: UsersService,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Cấp mã OTP mới cho SĐT: vô hiệu mã cũ chưa dùng, sinh mã 6 số, gửi SMS.
   * SĐT đã đăng ký thì 409. debugCode chỉ xuất hiện khi OTP_SANDBOX=true
   * (đọc lúc gọi) — môi trường thật không bao giờ trả mã trong response.
   */
  async request(
    phone: string,
    ip: string | null,
  ): Promise<{ expiresIn: number; debugCode?: string }> {
    const normalized = normalizePhone(phone);
    if (!normalized) {
      throw new AppException(
        'VALIDATION_ERROR',
        'phone phải là số điện thoại di động Việt Nam hợp lệ',
        HttpStatus.BAD_REQUEST,
      );
    }

    const existing = await this.usersService.findByPhone(normalized);
    if (existing) {
      throw new AppException(
        'PHONE_ALREADY_EXISTS',
        'Số điện thoại đã được sử dụng',
        HttpStatus.CONFLICT,
      );
    }

    const now = new Date();
    await this.otpCodes.update(
      { phone: normalized, consumedAt: IsNull() },
      { consumedAt: now },
    );

    const code = String(randomInt(0, 10 ** OTP_LENGTH)).padStart(OTP_LENGTH, '0');
    const codeHash = await hash(code, BCRYPT_COST);
    const sandbox = process.env.OTP_SANDBOX === 'true';

    await this.otpCodes.insert({
      phone: normalized,
      codeHash,
      purpose: 'register',
      attempts: 0,
      consumedAt: null,
      expiresAt: new Date(now.getTime() + OTP_TTL_SECONDS * 1000),
      requestIp: ip,
    });
    await this.smsSender.sendSms(normalized, `Ma OTP: ${code}, hieu luc 5 phut`);

    // Không bao giờ ghi mã thô hay hash vào metadata audit
    await this.auditService.logStandalone({
      actorId: null,
      actorRole: null,
      action: AuditAction.AUTH_OTP_REQUESTED,
      targetType: 'user',
      targetId: null,
      metadata: { phone: normalized, sandbox },
    });

    return sandbox
      ? { expiresIn: OTP_TTL_SECONDS, debugCode: code }
      : { expiresIn: OTP_TTL_SECONDS };
  }
}
