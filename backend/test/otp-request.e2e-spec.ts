import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { openOwnerDataSource } from './support/owner-data-source.js';

// Cần PostgreSQL đã chạy migration + seed: npm run db:reset hoặc migration:run + seed
describe('Xin mã OTP đăng ký (F11, e2e)', () => {
  let app: INestApplication<App>;
  let owner: DataSource;
  let savedOtpLimit: string | undefined;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    setupApp(app);
    await app.init();
    owner = await openOwnerDataSource();
  });

  afterAll(async () => {
    await app.close();
    await owner.destroy();
    if (savedOtpLimit !== undefined) {
      process.env.RATE_LIMIT_OTP_PER_MIN = savedOtpLimit;
    }
  });

  /** SĐT unique đúng format: 84 + 9 chữ số cuối của timestamp (ms thay đổi nhanh). */
  function newPhone(prefix = '84') {
    return `${prefix}${String(Date.now()).slice(-9)}`;
  }

  function requestOtp(phone: string) {
    return request(app.getHttpServer())
      .post('/api/auth/otp/request')
      .send({ phone });
  }

  it('SĐT mới -> 200, expiresIn 300, có debugCode 6 số (OTP_SANDBOX=true)', async () => {
    const res = await requestOtp(newPhone()).expect(200);
    expect(res.body.expiresIn).toBe(300);
    expect(res.body.debugCode).toMatch(/^\d{6}$/);
  });

  it('xin lại trong 60 giây -> 429 RATE_LIMITED; định dạng khác của cùng số vẫn tính một key', async () => {
    const phone = newPhone();
    await requestOtp(phone).expect(200);

    const retry = await requestOtp(phone).expect(429);
    expect(retry.body.code).toBe('RATE_LIMITED');
    expect(retry.body.details.retryAfter).toBeGreaterThan(0);
    expect(retry.body.details.retryAfter).toBeLessThanOrEqual(60);

    // +84... phải trùng tracker cooldown với dạng không dấu cộng (Review Focus F11)
    const retryVariant = await requestOtp(`+${phone}`).expect(429);
    expect(retryVariant.body.code).toBe('RATE_LIMITED');
  });

  it('SĐT đã đăng ký -> 409 PHONE_ALREADY_EXISTS, không cấp mã', async () => {
    // Chèn user có SĐT trực tiếp qua owner DS — case này không phụ thuộc luồng đăng ký mới
    const phone = newPhone();
    await owner.query(
      `INSERT INTO users (full_name, email, password_hash, phone)
       VALUES ('Khách có sẵn', NULL, 'not-a-real-hash', $1)`,
      [phone],
    );

    const res = await requestOtp(phone).expect(409);
    expect(res.body.code).toBe('PHONE_ALREADY_EXISTS');
  });

  it('format sai -> 400 VALIDATION_ERROR', async () => {
    const res = await requestOtp('12345').expect(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('vượt ngưỡng theo IP -> 429 RATE_LIMITED kèm retryAfter', async () => {
    // X-Forwarded-For riêng cho bucket IP trống, không kế thừa lượt của các
    // test trước (pattern login-ip-rate-limit của F9); env đọc lúc request
    savedOtpLimit = process.env.RATE_LIMIT_OTP_PER_MIN;
    process.env.RATE_LIMIT_OTP_PER_MIN = '2';
    const ip = `198.51.100.${Date.now() % 200 + 10}`;
    try {
      const r1 = await requestOtp(newPhone()).set('X-Forwarded-For', ip).expect(200);
      expect(r1.body.expiresIn).toBe(300);
      await requestOtp(newPhone()).set('X-Forwarded-For', ip).expect(200);
      const third = await requestOtp(newPhone())
        .set('X-Forwarded-For', ip)
        .expect(429);
      expect(third.body.code).toBe('RATE_LIMITED');
      expect(third.body.details.retryAfter).toBeGreaterThan(0);
    } finally {
      if (savedOtpLimit === undefined) delete process.env.RATE_LIMIT_OTP_PER_MIN;
      else process.env.RATE_LIMIT_OTP_PER_MIN = savedOtpLimit;
      savedOtpLimit = undefined;
    }
  });

  it('đăng ký bị throttle theo IP (bucket riêng của register, cùng ngưỡng env OTP)', async () => {
    // Bucket throttler là per-module: register (AuthModule) đếm riêng với
    // otp/request (OtpModule) nhưng cùng ngưỡng RATE_LIMIT_OTP_PER_MIN
    savedOtpLimit = process.env.RATE_LIMIT_OTP_PER_MIN;
    process.env.RATE_LIMIT_OTP_PER_MIN = '2';
    const ip = `198.51.100.${Date.now() % 200 + 10}`;
    try {
      const phone = newPhone();
      const otp = await requestOtp(phone).set('X-Forwarded-For', ip).expect(200);
      await request(app.getHttpServer())
        .post('/api/auth/register')
        .set('X-Forwarded-For', ip)
        .send({
          fullName: 'Khách Đếm Ngưỡng',
          phone,
          otpCode: otp.body.debugCode,
          password: 'Password@123',
        })
        .expect(201);
      // lượt thứ 2 của bucket register: guard còn cho qua, controller trả 400 mã sai
      await request(app.getHttpServer())
        .post('/api/auth/register')
        .set('X-Forwarded-For', ip)
        .send({ fullName: 'X', phone: newPhone(), otpCode: '000000', password: 'Password@123' })
        .expect(400);
      // lượt thứ 3: guard chặn TRƯỚC controller
      const limited = await request(app.getHttpServer())
        .post('/api/auth/register')
        .set('X-Forwarded-For', ip)
        .send({ fullName: 'X', phone: newPhone(), otpCode: '000000', password: 'Password@123' })
        .expect(429);
      expect(limited.body.code).toBe('RATE_LIMITED');
    } finally {
      if (savedOtpLimit === undefined) delete process.env.RATE_LIMIT_OTP_PER_MIN;
      else process.env.RATE_LIMIT_OTP_PER_MIN = savedOtpLimit;
      savedOtpLimit = undefined;
    }
  });
});
