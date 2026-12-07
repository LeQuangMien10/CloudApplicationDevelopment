import { HttpStatus } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { compare, hash } from 'bcrypt';
import { DataSource, EntityManager } from 'typeorm';
import { AccountsService } from '../accounts/accounts.service.js';
import { AuditAction } from '../audit/entities/audit-log.entity.js';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { User, UserRole, UserStatus } from '../users/entities/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { AuthService } from './auth.service.js';
import { LoginAttemptsService } from './login-attempts.service.js';
import { RegisterDto } from './dto/auth.dto.js';

vi.mock('bcrypt', () => ({ hash: vi.fn(), compare: vi.fn() }));

describe('AuthService', () => {
  const usersService = { findByIdentifierWithPassword: vi.fn() };
  const accountsService = { createForUser: vi.fn() };
  const jwtService = { signAsync: vi.fn(), decode: vi.fn() };
  const manager = { insert: vi.fn(), update: vi.fn() };
  const dataSource = {
    transaction: vi.fn(async (cb: (m: EntityManager) => unknown) =>
      cb(manager),
    ),
  };
  const auditService = { log: vi.fn(), logStandalone: vi.fn() };
  const loginAttempts = {
    recentFailures: vi.fn(async () => ({ count: 0, oldestFailureAt: null })),
    record: vi.fn(async () => {}),
  };
  const otpService = { peekOtp: vi.fn(), recordFailure: vi.fn() };

  const service = new AuthService(
    dataSource as unknown as DataSource,
    accountsService as unknown as AccountsService,
    usersService as unknown as UsersService,
    jwtService as unknown as JwtService,
    auditService as unknown as AuditService,
    loginAttempts as unknown as LoginAttemptsService,
    otpService as never,
  );

  const dto: RegisterDto = {
    fullName: 'Test User',
    phone: '0901234567',
    otpCode: '123456',
    email: 'test@example.com',
    password: 'Password@123',
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('register() — đăng ký bằng SĐT kèm OTP (F11)', () => {
    beforeEach(() => {
      vi.mocked(hash).mockResolvedValue('hashed-pw' as never);
      manager.insert.mockResolvedValue({ identifiers: [{ id: 'user-1' }] });
      manager.update.mockResolvedValue({});
      accountsService.createForUser.mockResolvedValue({
        accountNumber: '123456789012',
      });
      otpService.peekOtp.mockResolvedValue({ ok: true, otpId: 'otp-1' });
    });

    it('tạo user + account trong 1 transaction, xác minh OTP, đánh dấu mã đã dùng, không trả passwordHash', async () => {
      const res = await service.register(dto);

      expect(dataSource.transaction).toHaveBeenCalledTimes(1);
      expect(otpService.peekOtp).toHaveBeenCalledWith(
        manager,
        '84901234567',
        '123456',
      );
      expect(manager.insert).toHaveBeenCalledWith(User, {
        fullName: dto.fullName,
        email: 'test@example.com',
        passwordHash: 'hashed-pw',
        phone: '84901234567',
      });
      expect(accountsService.createForUser).toHaveBeenCalledWith(
        manager,
        'user-1',
      );
      expect(manager.update).toHaveBeenCalledWith(expect.anything(), 'otp-1', {
        consumedAt: expect.any(Date),
      });
      // audit log ghi trong cùng transaction với thao tác tạo user
      expect(auditService.log).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({
          action: AuditAction.AUTH_OTP_VERIFIED,
          metadata: { phone: '84901234567' },
        }),
      );
      expect(auditService.log).toHaveBeenCalledWith(manager, {
        actorId: 'user-1',
        actorRole: 'customer',
        action: AuditAction.AUTH_REGISTER,
        targetType: 'user',
        targetId: 'user-1',
        metadata: { accountNumber: '123456789012', phone: '84901234567' },
      });
      expect(res).toEqual({
        id: 'user-1',
        fullName: 'Test User',
        phone: '84901234567',
        email: 'test@example.com',
        accountNumber: '123456789012',
      });
      expect(res).not.toHaveProperty('passwordHash');
    });

    it('không gửi email thì insert email null và response email null, metadata auth_register vẫn có phone', async () => {
      const { email: _email, ...khongEmail } = dto;
      const res = await service.register(khongEmail);

      expect(manager.insert).toHaveBeenCalledWith(
        User,
        expect.objectContaining({ email: null, phone: '84901234567' }),
      );
      expect(res.email).toBeNull();
      expect(auditService.log).toHaveBeenCalledWith(
        manager,
        expect.objectContaining({
          action: AuditAction.AUTH_REGISTER,
          metadata: { accountNumber: '123456789012', phone: '84901234567' },
        }),
      );
    });

    it('mã sai -> increment đã trong transaction, recordFailure chỉ ghi audit, rồi 400; chạm ngưỡng -> 423', async () => {
      otpService.peekOtp.mockResolvedValue({
        ok: false,
        reason: 'wrong_code',
        otpId: 'otp-1',
        maxAttempts: false,
      });

      const err = await service.register(dto).then(
        () => null,
        (e) => e,
      );

      expect(err).toBeInstanceOf(AppException);
      expect(err.code).toBe('OTP_INVALID');
      expect(err.getStatus()).toBe(HttpStatus.BAD_REQUEST);
      // increment nằm trong transaction (peekOtp), recordFailure chỉ ghi audit
      expect(otpService.recordFailure).toHaveBeenCalledWith(
        '84901234567',
        'wrong_code',
      );
      expect(manager.insert).not.toHaveBeenCalled();

      otpService.peekOtp.mockResolvedValue({
        ok: false,
        reason: 'max_attempts',
        otpId: 'otp-1',
        maxAttempts: true,
      });
      const locked = await service.register(dto).then(
        () => null,
        (e) => e,
      );
      expect(locked).toBeInstanceOf(AppException);
      expect(locked.code).toBe('OTP_ATTEMPTS_EXCEEDED');
      expect(locked.getStatus()).toBe(423);
    });

    it('không có dòng otp (no_row) -> vẫn 400 OTP_INVALID và ghi audit', async () => {
      otpService.peekOtp.mockResolvedValue({
        ok: false,
        reason: 'no_row',
        otpId: null,
        maxAttempts: false,
      });

      const err = await service.register(dto).then(
        () => null,
        (e) => e,
      );

      expect(err).toBeInstanceOf(AppException);
      expect(err.code).toBe('OTP_INVALID');
      expect(otpService.recordFailure).toHaveBeenCalledWith(
        '84901234567',
        'no_row',
      );
    });

    it('SĐT trùng do race (users_phone_key) -> 409 PHONE_ALREADY_EXISTS', async () => {
      manager.insert.mockRejectedValue({
        code: '23505',
        constraint: 'users_phone_key',
      });

      const err = await service.register(dto).then(
        () => null,
        (e) => e,
      );

      expect(err).toBeInstanceOf(AppException);
      expect(err.code).toBe('PHONE_ALREADY_EXISTS');
      expect(err.getStatus()).toBe(HttpStatus.CONFLICT);
    });

    it('email trùng (users_email_key) -> 409 EMAIL_ALREADY_EXISTS', async () => {
      manager.insert.mockRejectedValue({
        code: '23505',
        constraint: 'users_email_key',
      });

      const err = await service.register(dto).then(
        () => null,
        (e) => e,
      );

      expect(err).toBeInstanceOf(AppException);
      expect(err.code).toBe('EMAIL_ALREADY_EXISTS');
      expect(err.getStatus()).toBe(HttpStatus.CONFLICT);
    });

    it('lỗi khác được ném lại nguyên trạng', async () => {
      manager.insert.mockRejectedValue(new Error('db down'));

      await expect(service.register(dto)).rejects.toThrow('db down');
    });
  });

  describe('login() — identifier là email hoặc SĐT (F12)', () => {
    const makeUser = (overrides: Partial<User> = {}): User =>
      ({
        id: 'u1',
        email: 'an@example.com',
        phone: '84901234567',
        passwordHash: '$2b$12$hash',
        role: UserRole.CUSTOMER,
        status: UserStatus.ACTIVE,
        ...overrides,
      }) as User;

    async function loginOk(identifier: string) {
      usersService.findByIdentifierWithPassword.mockResolvedValue(makeUser());
      vi.mocked(compare).mockResolvedValue(true as never);
      jwtService.signAsync.mockResolvedValue('token-abc' as never);
      jwtService.decode.mockReturnValue({ exp: 1000, iat: 100 });
      return service.login({ identifier, password: 'Password@123' });
    }

    it('đăng nhập đúng bằng email -> trả accessToken, tra cứu theo email', async () => {
      const res = await loginOk('an@example.com');

      expect(usersService.findByIdentifierWithPassword).toHaveBeenCalledWith(
        'an@example.com',
      );
      expect(jwtService.signAsync).toHaveBeenCalledWith({
        sub: 'u1',
        role: 'customer',
      });
      expect(auditService.logStandalone).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: 'u1',
          action: AuditAction.AUTH_LOGIN_SUCCESS,
        }),
      );
      expect(res).toEqual({ accessToken: 'token-abc', expiresIn: 900 });
    });

    it('đăng nhập bằng SĐT dạng 090... -> tra cứu theo E.164 đã chuẩn hóa', async () => {
      await loginOk('0901234567');

      expect(usersService.findByIdentifierWithPassword).toHaveBeenCalledWith(
        '84901234567',
      );
    });

    it('identifier SĐT sai format -> vẫn so hash giả rồi 401, không ném sớm (chống timing)', async () => {
      usersService.findByIdentifierWithPassword.mockResolvedValue(null);
      vi.mocked(compare).mockResolvedValue(false as never);

      const err = await service
        .login({ identifier: 'abc123', password: 'Password@123' })
        .then(
          () => null,
          (e) => e,
        );

      expect(err).toBeInstanceOf(AppException);
      expect(err.code).toBe('INVALID_CREDENTIALS');
      expect(vi.mocked(compare)).toHaveBeenCalledTimes(1);
    });

    it('sai mật khẩu -> 401 message mới, audit metadata dùng khóa identifier đã chuẩn hóa', async () => {
      usersService.findByIdentifierWithPassword.mockResolvedValue(makeUser());
      vi.mocked(compare).mockResolvedValue(false as never);

      const err = await service
        .login({ identifier: '0901234567', password: 'Sai@123' })
        .then(
          () => null,
          (e) => e,
        );

      expect(err).toBeInstanceOf(AppException);
      expect(err.code).toBe('INVALID_CREDENTIALS');
      expect(err.getStatus()).toBe(HttpStatus.UNAUTHORIZED);
      expect((err.getResponse() as { message: string }).message).toBe(
        'Email, số điện thoại hoặc mật khẩu không đúng',
      );
      expect(auditService.logStandalone).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: 'u1',
          action: AuditAction.AUTH_LOGIN_FAILED,
          metadata: expect.objectContaining({
            identifier: '84901234567',
            reason: 'invalid_credentials',
          }),
        }),
      );
    });

    it('email không tồn tại -> INVALID_CREDENTIALS, vẫn so hash giả (chống timing attack)', async () => {
      usersService.findByIdentifierWithPassword.mockResolvedValue(null);
      vi.mocked(compare).mockResolvedValue(false as never);

      const err = await service
        .login({ identifier: 'nobody@example.com', password: 'Password@123' })
        .then(
          () => null,
          (e) => e,
        );

      expect(err.code).toBe('INVALID_CREDENTIALS');
      expect(vi.mocked(compare)).toHaveBeenCalledTimes(1);
      // email không tồn tại: actorId null, vẫn ghi log thử nghiệm
      expect(auditService.logStandalone).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: null,
          action: AuditAction.AUTH_LOGIN_FAILED,
        }),
      );
    });

    it('user bị khóa -> 401 USER_LOCKED, audit metadata.identifier', async () => {
      usersService.findByIdentifierWithPassword.mockResolvedValue(
        makeUser({ status: UserStatus.LOCKED }),
      );
      vi.mocked(compare).mockResolvedValue(true as never);

      const err = await service
        .login({ identifier: 'an@example.com', password: 'Password@123' })
        .then(
          () => null,
          (e) => e,
        );

      expect(err).toBeInstanceOf(AppException);
      expect(err.code).toBe('USER_LOCKED');
      expect(err.getStatus()).toBe(HttpStatus.UNAUTHORIZED);
      expect(jwtService.signAsync).not.toHaveBeenCalled();
      expect(auditService.logStandalone).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: 'u1',
          action: AuditAction.AUTH_LOGIN_FAILED,
          metadata: expect.objectContaining({
            identifier: 'an@example.com',
            reason: 'user_locked',
          }),
        }),
      );
    });

    it('đăng nhập thành công ghi login_attempts success=true với identifier đã chuẩn hóa', async () => {
      await loginOk('0901234567');

      expect(loginAttempts.record).toHaveBeenCalledWith(
        '84901234567',
        null,
        true,
      );
    });

    it('sai mật khẩu ghi login_attempts success=false với identifier đã chuẩn hóa', async () => {
      usersService.findByIdentifierWithPassword.mockResolvedValue(makeUser());
      vi.mocked(compare).mockResolvedValue(false as never);

      await service
        .login({ identifier: '0901234567', password: 'Sai@123' })
        .catch(() => {});

      expect(loginAttempts.record).toHaveBeenCalledWith(
        '84901234567',
        null,
        false,
      );
    });

    it('đúng mật khẩu nhưng user bị khóa KHÔNG ghi login_attempts (không phải lần đoán)', async () => {
      usersService.findByIdentifierWithPassword.mockResolvedValue(
        makeUser({ status: UserStatus.LOCKED }),
      );
      vi.mocked(compare).mockResolvedValue(true as never);

      await service
        .login({ identifier: 'an@example.com', password: 'Password@123' })
        .catch(() => {});

      expect(loginAttempts.record).not.toHaveBeenCalled();
    });

    it('khách có cả email và SĐT: sai qua email ghi vào bộ đếm theo SĐT của user (một tài khoản một bộ đếm)', async () => {
      usersService.findByIdentifierWithPassword.mockResolvedValue(makeUser());
      vi.mocked(compare).mockResolvedValue(false as never);

      await service
        .login({ identifier: 'an@example.com', password: 'Sai@123' })
        .catch(() => {});

      expect(loginAttempts.recentFailures).toHaveBeenCalledWith('84901234567');
      expect(loginAttempts.record).toHaveBeenCalledWith(
        '84901234567',
        null,
        false,
      );
      // audit vẫn ghi đúng identifier người dùng đã gõ
      expect(auditService.logStandalone).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({ identifier: 'an@example.com' }),
        }),
      );
    });

    it('staff không có SĐT: bộ đếm theo email của user', async () => {
      usersService.findByIdentifierWithPassword.mockResolvedValue(
        makeUser({ phone: null, role: UserRole.OPERATOR }),
      );
      vi.mocked(compare).mockResolvedValue(false as never);

      await service
        .login({ identifier: 'an@example.com', password: 'Sai@123' })
        .catch(() => {});

      expect(loginAttempts.record).toHaveBeenCalledWith(
        'an@example.com',
        null,
        false,
      );
    });

    it('identifier thô dạng "user:<id>" không ghi được vào bộ đếm của tài khoản khác', async () => {
      usersService.findByIdentifierWithPassword.mockResolvedValue(null);
      vi.mocked(compare).mockResolvedValue(false as never);

      await service
        .login({ identifier: 'user:u1', password: 'Sai@123' })
        .catch(() => {});

      // không chuẩn hóa được thì không tra user, bucket là chuỗi thô
      expect(usersService.findByIdentifierWithPassword).not.toHaveBeenCalled();
      expect(loginAttempts.record).toHaveBeenCalledWith('user:u1', null, false);
    });

    it('khóa 5/15 của F9 theo tài khoản: đăng nhập qua email nhưng đếm theo SĐT -> 423 TRƯỚC bcrypt, audit metadata.identifier', async () => {
      usersService.findByIdentifierWithPassword.mockResolvedValue(makeUser());
      const oldest = new Date(Date.now() - 60_000);
      loginAttempts.recentFailures.mockResolvedValueOnce({
        count: 5,
        oldestFailureAt: oldest,
      });

      const err = await service
        .login({ identifier: 'an@example.com', password: 'Password@123' })
        .then(
          () => null,
          (e) => e,
        );

      expect(err).toBeInstanceOf(AppException);
      expect(err.code).toBe('LOGIN_TEMPORARILY_LOCKED');
      expect(err.getStatus()).toBe(423);
      expect(err.details.retryAfter).toBeGreaterThan(0);
      expect(err.details.retryAfter).toBeLessThanOrEqual(900);
      expect(loginAttempts.recentFailures).toHaveBeenCalledWith('84901234567');
      // khóa chặn trước bcrypt: kẻ đoán mật khẩu không được đốt CPU của hệ thống.
      // Tra user (một SELECT) chạy trước để biết bộ đếm của tài khoản
      expect(vi.mocked(compare)).not.toHaveBeenCalled();
      expect(loginAttempts.record).not.toHaveBeenCalled();
      expect(auditService.logStandalone).toHaveBeenCalledWith(
        expect.objectContaining({
          action: AuditAction.AUTH_LOGIN_LOCKED,
          metadata: expect.objectContaining({
            identifier: 'an@example.com',
            retryAfter: err.details.retryAfter,
          }),
        }),
      );
    });
  });
});
