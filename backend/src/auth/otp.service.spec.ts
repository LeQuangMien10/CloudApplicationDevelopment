import { HttpStatus } from '@nestjs/common';
import { hash } from 'bcrypt';
import { IsNull, type Repository } from 'typeorm';
import { AuditAction } from '../audit/entities/audit-log.entity.js';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { SMS_SENDER } from '../common/sms/sms.module.js';
import type { SmsSender } from '../common/sms/sms-sender.interface.js';
import { User } from '../users/entities/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { OtpCode } from './entities/otp-code.entity.js';
import { OtpService } from './otp.service.js';

vi.mock('bcrypt', () => ({ hash: vi.fn(), compare: vi.fn() }));

describe('OtpService.request (F11)', () => {
  const otpCodes = {
    update: vi.fn(async () => ({})),
    insert: vi.fn(async () => ({})),
  };
  const smsSender = { sendSms: vi.fn(async () => {}) };
  const usersService = { findByPhone: vi.fn() };
  const auditService = { log: vi.fn(), logStandalone: vi.fn(async () => {}) };

  const service = new OtpService(
    otpCodes as unknown as Repository<OtpCode>,
    smsSender as unknown as SmsSender,
    usersService as unknown as UsersService,
    auditService as unknown as AuditService,
  );

  const envSaved: Record<string, string | undefined> = {};

  function setEnv(key: string, value: string | undefined) {
    envSaved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hash).mockResolvedValue('otp-hash' as never);
    usersService.findByPhone.mockResolvedValue(null);
    setEnv('OTP_SANDBOX', undefined);
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(envSaved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('cấp mã hạn đúng 5 phút, trả expiresIn 300', async () => {
    const before = Date.now();
    const res = await service.request('0901234567', '127.0.0.1');

    const inserted = otpCodes.insert.mock.calls[0][0] as OtpCode;
    expect(inserted.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 298_000);
    expect(inserted.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 302_000);
    expect(res).toEqual({ expiresIn: 300 });
  });

  it('vô hiệu hóa mã cũ chưa dùng của cùng SĐT trước khi cấp mã mới', async () => {
    await service.request('0901234567', null);
    expect(otpCodes.update).toHaveBeenCalledWith(
      { phone: '84901234567', consumedAt: IsNull() },
      { consumedAt: expect.any(Date) },
    );
  });

  it('OTP_SANDBOX=true thì trả debugCode 6 số, trùng mã trong tin nhắn SMS', async () => {
    setEnv('OTP_SANDBOX', 'true');
    const res = await service.request('0901234567', null);
    expect(res.debugCode).toMatch(/^\d{6}$/);
    expect(smsSender.sendSms).toHaveBeenCalledWith(
      '84901234567',
      expect.stringContaining(`Ma OTP: ${res.debugCode}`),
    );
  });

  it('env đọc lúc gọi: OTP_SANDBOX=false thì không bao giờ trả debugCode', async () => {
    setEnv('OTP_SANDBOX', 'true');
    setEnv('OTP_SANDBOX', 'false');
    const res = await service.request('0901234567', null);
    expect(res.debugCode).toBeUndefined();
  });

  it('SĐT đã đăng ký thì 409 PHONE_ALREADY_EXISTS, không cấp mã, không gửi SMS', async () => {
    usersService.findByPhone.mockResolvedValue({ id: 'u-1' } as User);
    const err = await service.request('0901234567', null).catch((e) => e);

    expect(err).toBeInstanceOf(AppException);
    expect(err.code).toBe('PHONE_ALREADY_EXISTS');
    expect(err.getStatus()).toBe(HttpStatus.CONFLICT);
    expect(otpCodes.insert).not.toHaveBeenCalled();
    expect(smsSender.sendSms).not.toHaveBeenCalled();
  });

  it('gửi SMS với SĐT đã chuẩn hóa E.164, bất kể định dạng đầu vào', async () => {
    await service.request('+84901234567', null);
    expect(smsSender.sendSms).toHaveBeenCalledWith(
      '84901234567',
      expect.any(String),
    );
  });

  it('ghi audit auth_otp_requested kèm phone và sandbox, không bao giờ chứa mã', async () => {
    setEnv('OTP_SANDBOX', 'true');
    await service.request('0901234567', '10.0.0.1');

    expect(auditService.logStandalone).toHaveBeenCalledTimes(1);
    const entry = auditService.logStandalone.mock.calls[0][0];
    expect(entry.action).toBe(AuditAction.AUTH_OTP_REQUESTED);
    expect(entry.metadata).toEqual({ phone: '84901234567', sandbox: true });
    expect(entry.metadata).not.toHaveProperty('code');
    expect(entry.metadata).not.toHaveProperty('codeHash');
    expect(entry.metadata).not.toHaveProperty('debugCode');
  });

  it('gọi trực tiếp với SĐT sai format thì 400 VALIDATION_ERROR', async () => {
    const err = await service.request('abc', null).catch((e) => e);
    expect(err).toBeInstanceOf(AppException);
    expect(err.code).toBe('VALIDATION_ERROR');
    expect(err.getStatus()).toBe(HttpStatus.BAD_REQUEST);
  });
});
