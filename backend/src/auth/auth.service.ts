import { HttpStatus, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { compare, hash } from 'bcrypt';
import { DataSource } from 'typeorm';
import { AccountsService } from '../accounts/accounts.service.js';
import { AuditAction } from '../audit/entities/audit-log.entity.js';
import { AuditService } from '../audit/audit.service.js';
import { getRequestContext } from '../common/request-context.js';
import { isUniqueViolation } from '../common/db-errors.js';
import { AppException } from '../common/exceptions/app.exception.js';
import { User, UserStatus } from '../users/entities/user.entity.js';
import { UsersService } from '../users/users.service.js';
import {
  LoginDto,
  LoginResponseDto,
  RegisterDto,
  RegisterResponseDto,
} from './dto/auth.dto.js';
import { OtpCode } from './entities/otp-code.entity.js';
import { normalizePhone } from './phone.util.js';
import {
  LOCKOUT_THRESHOLD,
  LOCKOUT_WINDOW_MINUTES,
  LoginAttemptsService,
} from './login-attempts.service.js';
import { OtpService } from './otp.service.js';

const BCRYPT_COST = 12;

/**
 * Hash của một mật khẩu ngẫu nhiên. Khi email không tồn tại vẫn chạy
 * bcrypt.compare với hash này để thời gian phản hồi không tiết lộ
 * email có tồn tại trong hệ thống hay không (timing attack).
 */
const DUMMY_HASH =
  '$2b$12$VfMBfdYr4NiKjLwVlN9R6.CLZWXNTlpZy72bsJkUYc5c0wCBYscwG';

/** Phụ trách: TV2 Châu Anh
 * - register(): xác minh OTP, tạo User + Account trong 1 DB transaction (F11)
 * - login(): so khớp mật khẩu, kiểm tra trạng thái, ký JWT { sub, role }
 * Mọi luồng đều ghi audit log (F2): register và khóa/mở user trong cùng transaction,
 * đăng nhập thất bại/thành công ghi độc lập vì không có transaction bao ngoài.
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly accountsService: AccountsService,
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly auditService: AuditService,
    private readonly loginAttempts: LoginAttemptsService,
    private readonly otpService: OtpService,
  ) {}

  /**
   * F11: đăng ký bằng SĐT sau khi xác minh OTP. Cấu trúc 2 pha: peekOtp so
   * khớp + tăng attempts TRONG transaction (giữ FOR UPDATE, increment không
   * bị rollback nuốt vì transaction trả kết quả rồi commit, không throw);
   * recordFailure chỉ ghi audit sau khi commit; ném 400/423 ở ngoài.
   */
  async register(dto: RegisterDto): Promise<RegisterResponseDto> {
    const phone = normalizePhone(dto.phone);
    if (!phone) {
      throw new AppException(
        'VALIDATION_ERROR',
        'phone phải là số điện thoại di động Việt Nam hợp lệ',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Hash TRƯỚC khi mở transaction — đừng giữ transaction chờ ~100ms hash CPU
    const passwordHash = await hash(dto.password, BCRYPT_COST);

    let outcome;
    try {
      outcome = await this.dataSource.transaction(async (manager) => {
        const peek = await this.otpService.peekOtp(manager, phone, dto.otpCode);
        if (!peek.ok) {
          return {
            ok: false as const,
            phone,
            reason: peek.reason,
            maxAttempts: peek.maxAttempts,
          };
        }

        const userResult = await manager.insert(User, {
          fullName: dto.fullName,
          email: dto.email ?? null,
          passwordHash,
          phone,
        });
        const userId: string = userResult.identifiers[0].id;
        const account = await this.accountsService.createForUser(
          manager,
          userId,
        );

        await manager.update(OtpCode, peek.otpId, { consumedAt: new Date() });
        await this.auditService.log(manager, {
          actorId: userId,
          actorRole: 'customer',
          action: AuditAction.AUTH_OTP_VERIFIED,
          targetType: 'user',
          targetId: userId,
          metadata: { phone },
        });
        await this.auditService.log(manager, {
          actorId: userId,
          actorRole: 'customer',
          action: AuditAction.AUTH_REGISTER,
          targetType: 'user',
          targetId: userId,
          metadata: { accountNumber: account.accountNumber, phone },
        });

        return {
          ok: true as const,
          response: {
            id: userId,
            fullName: dto.fullName,
            phone,
            email: dto.email ?? null,
            accountNumber: account.accountNumber,
          },
        };
      });
    } catch (err) {
      if (isUniqueViolation(err, 'users_phone_key')) {
        throw new AppException(
          'PHONE_ALREADY_EXISTS',
          'Số điện thoại đã được sử dụng',
          HttpStatus.CONFLICT,
        );
      }
      if (isUniqueViolation(err, 'users_email_key')) {
        throw new AppException(
          'EMAIL_ALREADY_EXISTS',
          'Email đã được sử dụng',
          HttpStatus.CONFLICT,
        );
      }
      throw err;
    }

    if (!outcome.ok) {
      await this.otpService.recordFailure(outcome.phone, outcome.reason);
      throw outcome.maxAttempts
        ? new AppException(
            'OTP_ATTEMPTS_EXCEEDED',
            'Bạn đã nhập sai mã quá nhiều lần, hãy yêu cầu mã mới',
            HttpStatus.LOCKED,
          )
        : new AppException(
            'OTP_INVALID',
            'Mã OTP không đúng hoặc đã hết hạn',
            HttpStatus.BAD_REQUEST,
          );
    }
    return outcome.response;
  }

  /**
   * F12: đăng nhập bằng identifier — chứa '@' là đường email (đã lowercase bởi
   * Transform), còn lại là SĐT đi qua normalizePhone. SĐT sai format thì không
   * tra cứu được user nhưng vẫn so khớp DUMMY_HASH để thời gian phản hồi không
   * tiết lộ. Audit ghi identifier đã chuẩn hóa (chuẩn hóa không được thì ghi
   * identifier thô, tránh ghi NULL vào DB).
   *
   * Bộ đếm khóa của F9 đếm theo TÀI KHOẢN: tìm thấy user thì bucket là SĐT của
   * user (không có SĐT thì email), nên sai qua email hay qua SĐT đều cộng vào
   * cùng một bộ đếm. Không tìm thấy thì bucket là identifier như trên. Không
   * dùng `user:<id>` vì identifier thô do người gọi tự gõ có thể trùng chuỗi đó
   * và khóa được tài khoản khác; còn SĐT hay email thì không trùng được: chuỗi
   * có '@' luôn đi đường email, chuỗi chuẩn hóa được thành SĐT thì chính là SĐT đó.
   */
  async login(dto: LoginDto): Promise<LoginResponseDto> {
    const isEmail = dto.identifier.includes('@');
    const identifierNorm = isEmail
      ? dto.identifier
      : normalizePhone(dto.identifier);
    const identifier = identifierNorm ?? dto.identifier;
    const ip = getRequestContext()?.ip ?? null;

    // Tra user trước khi kiểm tra khóa để email và SĐT của cùng một người chung
    // bộ đếm. Chỉ là một SELECT theo cột có index, vẫn chạy trước bcrypt
    const user = identifierNorm
      ? await this.usersService.findByIdentifierWithPassword(identifierNorm)
      : null;
    const bucket = (user && (user.phone ?? user.email)) ?? identifier;

    // Khóa đăng nhập (F9) kiểm tra TRƯỚC bcrypt: người đoán mật khẩu không được
    // tiêu tốn thêm bcrypt CPU của hệ thống khi đã vượt ngưỡng
    const { count, oldestFailureAt } =
      await this.loginAttempts.recentFailures(bucket);
    if (count >= LOCKOUT_THRESHOLD) {
      const windowMs = LOCKOUT_WINDOW_MINUTES * 60_000;
      const retryAfter = oldestFailureAt
        ? Math.max(
            1,
            Math.ceil(
              (oldestFailureAt.getTime() + windowMs - Date.now()) / 1000,
            ),
          )
        : LOCKOUT_WINDOW_MINUTES * 60;
      await this.auditService.logStandalone({
        actorId: null,
        actorRole: null,
        action: AuditAction.AUTH_LOGIN_LOCKED,
        targetType: 'user',
        targetId: null,
        metadata: { identifier, retryAfter },
      });
      throw new AppException(
        'LOGIN_TEMPORARILY_LOCKED',
        'Đăng nhập tạm khóa do sai mật khẩu nhiều lần, thử lại sau',
        HttpStatus.LOCKED,
        { retryAfter },
      );
    }

    // Luôn chạy bcrypt.compare (kể cả khi identifier không tồn tại) để thời gian
    // phản hồi đồng nhất; sai identifier hoặc sai mật khẩu -> cùng một thông báo
    const passwordOk = await compare(
      dto.password,
      user?.passwordHash ?? DUMMY_HASH,
    );
    if (!user || !passwordOk) {
      await this.loginAttempts.record(bucket, ip, false);
      // actorId null khi identifier không tồn tại; không bao giờ ghi mật khẩu vào metadata
      await this.auditService.logStandalone({
        actorId: user?.id ?? null,
        actorRole: user?.role ?? null,
        action: AuditAction.AUTH_LOGIN_FAILED,
        targetType: 'user',
        targetId: user?.id ?? null,
        metadata: { identifier, reason: 'invalid_credentials' },
      });
      throw new AppException(
        'INVALID_CREDENTIALS',
        'Email, số điện thoại hoặc mật khẩu không đúng',
        HttpStatus.UNAUTHORIZED,
      );
    }

    // So khớp mật khẩu TRƯỚC, khóa SAU: chỉ người biết đúng mật khẩu mới thấy tài khoản bị khóa.
    // Người này biết mật khẩu thật, không phải đoán — không ghi vào login_attempts.
    if (user.status !== UserStatus.ACTIVE) {
      await this.auditService.logStandalone({
        actorId: user.id,
        actorRole: user.role,
        action: AuditAction.AUTH_LOGIN_FAILED,
        targetType: 'user',
        targetId: user.id,
        metadata: { identifier, reason: 'user_locked' },
      });
      throw new AppException(
        'USER_LOCKED',
        'Tài khoản đã bị khóa',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const accessToken = await this.jwtService.signAsync({
      sub: user.id,
      role: user.role,
    });
    const { exp, iat } = this.jwtService.decode(accessToken) as {
      exp: number;
      iat: number;
    };

    // Đăng nhập thành công đưa bộ đếm về 0: các dòng fail cũ bị bỏ qua khi đếm
    await this.loginAttempts.record(bucket, ip, true);
    await this.auditService.logStandalone({
      actorId: user.id,
      actorRole: user.role,
      action: AuditAction.AUTH_LOGIN_SUCCESS,
      targetType: 'user',
      targetId: user.id,
    });

    return { accessToken, expiresIn: exp - iat };
  }
}
