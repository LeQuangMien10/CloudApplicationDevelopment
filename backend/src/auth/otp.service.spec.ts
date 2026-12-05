import { HttpStatus } from '@nestjs/common';
import { compare, hash } from 'bcrypt';
import { IsNull, type EntityManager, type Repository } from 'typeorm';
import { AuditAction } from '../audit/entities/audit-log.entity.js';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/exceptions/app.exception.js';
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
    query: vi.fn(async () => []),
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
    expect(inserted.expiresAt.getTime()).toBeGreaterThanOrEqual(
      before + 298_000,
    );
    expect(inserted.expiresAt.getTime()).toBeLessThanOrEqual(
      Date.now() + 302_000,
    );
    expect(res).toEqual({ expiresIn: 300 });
  });

  it('vô hiệu hóa mã cũ chưa dùng của cùng SĐT trước khi cấp mã mới', async () => {
    await service.request('0901234567', null);
    expect(otpCodes.update).toHaveBeenCalledWith(
      { phone: '84901234567', consumedAt: IsNull() },
      { consumedAt: expect.any(Date) },
    );
  });

  it('xin lại trong 60 giây -> 429 RATE_LIMITED kèm retryAfter tính từ DB, không cấp mã (cooldown sống qua restart)', async () => {
    otpCodes.query.mockResolvedValue([{ retry_after: 42 }]);

    const err = await service.request('0901234567', null).catch((e) => e);

    expect(err).toBeInstanceOf(AppException);
    expect(err.code).toBe('RATE_LIMITED');
    expect(err.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(err.details.retryAfter).toBe(42);
    // truy vấn cooldown theo SĐT ĐÃ chuẩn hóa trong cửa sổ 60 giây
    expect(otpCodes.query).toHaveBeenCalledWith(
      expect.stringContaining(
        "created_at > now() - ($2 || ' seconds')::interval",
      ),
      ['84901234567', '60'],
    );
    expect(otpCodes.insert).not.toHaveBeenCalled();
    expect(smsSender.sendSms).not.toHaveBeenCalled();
  });

  it('hết cooldown (không có dòng trong cửa sổ 60 giây) thì cấp mã bình thường', async () => {
    otpCodes.query.mockResolvedValue([]);

    const res = await service.request('0901234567', null);

    expect(res.expiresIn).toBe(300);
    expect(otpCodes.insert).toHaveBeenCalledTimes(1);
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

describe('OtpService.peekOtp + recordFailure (F11)', () => {
  const otpCodes = {
    update: vi.fn(async () => ({})),
    insert: vi.fn(async () => ({})),
    query: vi.fn(async () => [{ attempts: 1 }]),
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

  const manager = {
    createQueryBuilder: vi.fn(),
    // manager.query với UPDATE trả [rows, rowCount] theo driver Postgres của TypeORM
    query: vi.fn(async () => [[{ attempts: 1 }], 1]),
  };

  /** Chuỗi query builder FOR UPDATE kết thúc bằng getOne trả về row. */
  function qbReturns(row: OtpCode | null) {
    const qb = {
      where: vi.fn().mockReturnThis(),
      orderBy: vi.fn().mockReturnThis(),
      setLock: vi.fn().mockReturnThis(),
      getOne: vi.fn(async () => row),
    };
    manager.createQueryBuilder.mockReturnValue(qb);
    return qb;
  }

  const validRow = (overrides: Partial<OtpCode> = {}): OtpCode =>
    ({
      id: 'otp-1',
      phone: '84901234567',
      codeHash: '$2b$12$hash',
      attempts: 0,
      consumedAt: null,
      expiresAt: new Date(Date.now() + 300_000),
      createdAt: new Date(),
      ...overrides,
    }) as OtpCode;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hash).mockResolvedValue('otp-hash' as never);
  });

  describe('peekOtp — so khớp trong transaction giữ FOR UPDATE', () => {
    it('mã đúng, mã còn hạn và chưa dùng -> { ok: true, otpId }, không ghi gì DB', async () => {
      const qb = qbReturns(validRow());
      vi.mocked(compare).mockResolvedValue(true as never);

      const outcome = await service.peekOtp(
        manager as unknown as EntityManager,
        '84901234567',
        '123456',
      );

      expect(outcome).toEqual({ ok: true, otpId: 'otp-1' });
      expect(qb.setLock).toHaveBeenCalledWith('pessimistic_write');
      expect(otpCodes.update).not.toHaveBeenCalled();
      expect(otpCodes.insert).not.toHaveBeenCalled();
    });

    it('không có dòng otp cho SĐT -> { ok: false, reason: no_row, maxAttempts false }', async () => {
      qbReturns(null);
      const outcome = await service.peekOtp(
        manager as unknown as EntityManager,
        '84901234567',
        '123456',
      );
      expect(outcome).toEqual({
        ok: false,
        reason: 'no_row',
        otpId: null,
        maxAttempts: false,
      });
      expect(manager.query).not.toHaveBeenCalled();
    });

    it('mã sai -> tăng attempts BẰNG MANAGER (còn giữ khóa) và trả maxAttempts=false', async () => {
      qbReturns(validRow());
      manager.query.mockResolvedValue([[{ attempts: 3 }], 1]);
      vi.mocked(compare).mockResolvedValue(false as never);
      const outcome = await service.peekOtp(
        manager as unknown as EntityManager,
        '84901234567',
        '999999',
      );
      expect(outcome).toEqual({
        ok: false,
        reason: 'wrong_code',
        otpId: 'otp-1',
        maxAttempts: false,
      });
      // increment phải chạy qua manager của transaction — nếu tăng sau khi
      // nhả khóa thì request xếp hàng sau đều đọc attempts cũ (dò song song)
      expect(manager.query).toHaveBeenCalledWith(
        expect.stringContaining('attempts = attempts + 1'),
        ['otp-1'],
      );
    });

    it('lần sai thứ 5 (bump chạm ngưỡng) -> reason max_attempts, maxAttempts=true', async () => {
      qbReturns(validRow({ attempts: 4 }));
      manager.query.mockResolvedValue([[{ attempts: 5 }], 1]);
      vi.mocked(compare).mockResolvedValue(false as never);
      const outcome = await service.peekOtp(
        manager as unknown as EntityManager,
        '84901234567',
        '999999',
      );
      expect(outcome).toEqual({
        ok: false,
        reason: 'max_attempts',
        otpId: 'otp-1',
        maxAttempts: true,
      });
    });

    it('mã đúng nhưng hết hạn -> tăng attempts, trả reason expired', async () => {
      qbReturns(validRow({ expiresAt: new Date(Date.now() - 1_000) }));
      manager.query.mockResolvedValue([[{ attempts: 1 }], 1]);
      vi.mocked(compare).mockResolvedValue(true as never);
      const outcome = await service.peekOtp(
        manager as unknown as EntityManager,
        '84901234567',
        '123456',
      );
      expect(outcome).toEqual({
        ok: false,
        reason: 'expired',
        otpId: 'otp-1',
        maxAttempts: false,
      });
      expect(manager.query).toHaveBeenCalled();
    });

    it('mã đúng nhưng đã dùng -> tăng attempts, trả reason consumed', async () => {
      qbReturns(validRow({ consumedAt: new Date(Date.now() - 5_000) }));
      manager.query.mockResolvedValue([[{ attempts: 1 }], 1]);
      vi.mocked(compare).mockResolvedValue(true as never);
      const outcome = await service.peekOtp(
        manager as unknown as EntityManager,
        '84901234567',
        '123456',
      );
      expect(outcome).toEqual({
        ok: false,
        reason: 'consumed',
        otpId: 'otp-1',
        maxAttempts: false,
      });
    });

    it('mã đã đủ 5 lần sai (attempts chạm ngưỡng) thì CHẾT cả với mã đúng, không đốt bcrypt, không tăng nữa', async () => {
      qbReturns(validRow({ attempts: 5 }));
      const outcome = await service.peekOtp(
        manager as unknown as EntityManager,
        '84901234567',
        '123456',
      );
      expect(outcome).toEqual({
        ok: false,
        reason: 'max_attempts',
        otpId: 'otp-1',
        maxAttempts: true,
      });
      // chặn TRƯỚC bcrypt: kẻ đoán mã không được tiêu tốn CPU của hệ thống
      expect(vi.mocked(compare)).not.toHaveBeenCalled();
      expect(manager.query).not.toHaveBeenCalled();
    });
  });

  describe('recordFailure — chỉ ghi audit (increment đã nằm trong transaction)', () => {
    it('ghi auth_otp_failed kèm phone và reason gốc', async () => {
      await service.recordFailure('84901234567', 'wrong_code');

      expect(auditService.logStandalone).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.AUTH_OTP_FAILED,
          metadata: { phone: '84901234567', reason: 'wrong_code' },
        }),
      );
      // increment không còn ở đây — đã chuyển vào peekOtp trong transaction
      expect(otpCodes.query).not.toHaveBeenCalled();
      expect(otpCodes.update).not.toHaveBeenCalled();
    });

    it('reason max_attempts đi thẳng vào metadata', async () => {
      await service.recordFailure('84901234567', 'max_attempts');

      expect(auditService.logStandalone).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: { phone: '84901234567', reason: 'max_attempts' },
        }),
      );
    });
  });
});
