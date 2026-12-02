import { afterEach, describe, expect, it } from 'vitest';
import { RATE_LIMIT_TRACKS } from './rate-limits.js';

describe('RATE_LIMIT_TRACKS — gom cấu hình rate limit một chỗ', () => {
  const saved: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function setEnv(key: string, value: string | undefined) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  it('bỏ env thì dùng mặc định trong code, đúng tên track và ttl cũ', () => {
    setEnv('RATE_LIMIT_LOGIN_PER_MIN', undefined);
    setEnv('RATE_LIMIT_TRANSFER_PER_MIN', undefined);
    expect(RATE_LIMIT_TRACKS.loginIp).toEqual({
      name: 'login-ip',
      ttl: 60_000,
      limit: expect.any(Function),
    });
    expect(RATE_LIMIT_TRACKS.loginIp.limit()).toBe(5);
    expect(RATE_LIMIT_TRACKS.transferUser).toEqual({
      name: 'transfer-user',
      ttl: 60_000,
      limit: expect.any(Function),
    });
    expect(RATE_LIMIT_TRACKS.transferUser.limit()).toBe(30);
  });

  it('đọc env lúc gọi limit(), không lúc import', () => {
    setEnv('RATE_LIMIT_LOGIN_PER_MIN', '7');
    setEnv('RATE_LIMIT_TRANSFER_PER_MIN', '44');
    expect(RATE_LIMIT_TRACKS.loginIp.limit()).toBe(7);
    expect(RATE_LIMIT_TRACKS.transferUser.limit()).toBe(44);
  });

  it('env sai dạng thì dùng mặc định', () => {
    setEnv('RATE_LIMIT_LOGIN_PER_MIN', 'abc');
    expect(RATE_LIMIT_TRACKS.loginIp.limit()).toBe(5);
  });

  it('otp-ip đọc RATE_LIMIT_OTP_PER_MIN, mặc định 5 (F11)', () => {
    setEnv('RATE_LIMIT_OTP_PER_MIN', undefined);
    expect(RATE_LIMIT_TRACKS.otpIp).toEqual({
      name: 'otp-ip',
      ttl: 60_000,
      limit: expect.any(Function),
    });
    expect(RATE_LIMIT_TRACKS.otpIp.limit()).toBe(5);
    setEnv('RATE_LIMIT_OTP_PER_MIN', '9');
    expect(RATE_LIMIT_TRACKS.otpIp.limit()).toBe(9);
  });

  it('otp-phone là cooldown 60 giây, 1 yêu cầu — hằng nghiệp vụ, không env (F11)', () => {
    expect(RATE_LIMIT_TRACKS.otpPhone).toEqual({
      name: 'otp-phone',
      ttl: 60_000,
      limit: expect.any(Function),
    });
    expect(RATE_LIMIT_TRACKS.otpPhone.limit()).toBe(1);
  });
});
