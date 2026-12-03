import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { compare, hash } from 'bcrypt';
import { randomInt } from 'crypto';
import { IsNull, type EntityManager, Repository } from 'typeorm';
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
/** Cooldown xin lại mã theo SĐT — kiểm tra trong DB, sống qua restart. */
export const OTP_COOLDOWN_SECONDS = 60;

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

    // Cooldown theo SĐT ĐÃ CHUẨN HÓA, kiểm tra trong DB thay vì bộ nhớ đếm
    // của throttler: sống qua restart, chạy nhiều backend dùng chung một cửa
    // sổ, và không phải đọc body thô ở guard trước ValidationPipe
    const inCooldown = (await this.otpCodes.query(
      `SELECT EXTRACT(EPOCH FROM (created_at + ($2 || ' seconds')::interval - now()))::int AS retry_after
       FROM otp_codes
       WHERE phone = $1 AND created_at > now() - ($2 || ' seconds')::interval
       ORDER BY created_at DESC
       LIMIT 1`,
      [normalized, String(OTP_COOLDOWN_SECONDS)],
    )) as Array<{ retry_after: number }>;
    if (inCooldown?.length) {
      throw new AppException(
        'RATE_LIMITED',
        'Quá nhiều yêu cầu, thử lại sau',
        HttpStatus.TOO_MANY_REQUESTS,
        { retryAfter: Math.max(1, Number(inCooldown[0].retry_after)) },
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

  /**
   * So khớp mã OTP TRONG transaction đăng ký, giữ FOR UPDATE dòng otp mới nhất
   * của SĐT (design.md §3: chấp nhận giữ khóa ~100ms trong lúc bcrypt so khớp,
   * để attempts và consumed_at nhất quán dưới cùng một khóa). Khi mã lỗi vẫn
   * trả kèm otpId của dòng để recordFailure tăng attempts sau khi transaction
   * chính rollback — rollback không được nuốt mất bộ đếm.
   */
  async peekOtp(
    manager: EntityManager,
    phone: string,
    otpCode: string,
  ): Promise<
    | { ok: true; otpId: string }
    | {
        ok: false;
        reason: 'wrong_code' | 'expired' | 'consumed' | 'max_attempts';
        otpId: string;
      }
    | { ok: false; reason: 'no_row' }
  > {
    const row: OtpCode | null = await manager
      .createQueryBuilder(OtpCode, 'o')
      .where('o.phone = :phone', { phone })
      .orderBy('o.createdAt', 'DESC')
      .setLock('pessimistic_write')
      .getOne();
    if (!row) return { ok: false, reason: 'no_row' };

    // Mã đã đủ 5 lần sai thì CHẾT, cả với mã đúng — chặn TRƯỚC bcrypt để
    // kẻ đoán mã không được tiêu tốn CPU của hệ thống (design.md §5)
    if (row.attempts >= OTP_MAX_ATTEMPTS) {
      return { ok: false, reason: 'max_attempts', otpId: row.id };
    }

    const matches = await compare(otpCode, row.codeHash);
    if (!matches) return { ok: false, reason: 'wrong_code', otpId: row.id };
    if (row.expiresAt.getTime() < Date.now()) {
      return { ok: false, reason: 'expired', otpId: row.id };
    }
    if (row.consumedAt) return { ok: false, reason: 'consumed', otpId: row.id };
    return { ok: true, otpId: row.id };
  }

  /**
   * Ghi nhận một lần nhập OTP sai, chạy NGOÀI transaction đăng ký (một lệnh
   * UPDATE duy nhất, tự commit). Attempts chạm OTP_MAX_ATTEMPTS thì audit ghi
   * reason 'max_attempts'. Không bao giờ ghi mã thô hay hash vào metadata.
   */
  async recordFailure(
    phone: string,
    otpId: string | null,
    reason: 'wrong_code' | 'expired' | 'consumed' | 'no_row' | 'max_attempts',
  ): Promise<{ maxAttempts: boolean }> {
    let attempts: number | null = null;
    if (otpId) {
      // repo.query với UPDATE trả [rows, rowCount] (đặc thù driver Postgres của TypeORM)
      const raw: unknown = await this.otpCodes.query(
        `UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1 RETURNING attempts`,
        [otpId],
      );
      const updatedRows = (
        Array.isArray(raw) && Array.isArray(raw[0]) ? raw[0] : raw
      ) as Array<{ attempts: number }>;
      attempts = Number(updatedRows?.[0]?.attempts ?? 0);
    }
    const maxAttempts = attempts !== null && attempts >= OTP_MAX_ATTEMPTS;
    await this.auditService.logStandalone({
      actorId: null,
      actorRole: null,
      action: AuditAction.AUTH_OTP_FAILED,
      targetType: 'user',
      targetId: null,
      metadata: { phone, reason: maxAttempts ? 'max_attempts' : reason },
    });
    return { maxAttempts };
  }
}
