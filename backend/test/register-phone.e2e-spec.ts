import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { openOwnerDataSource } from './support/owner-data-source.js';
import { registerCustomer, uniquePhone } from './support/register-customer.js';

// Cần PostgreSQL đã chạy migration + seed: npm run db:reset hoặc migration:run + seed
describe('Đăng ký bằng SĐT kèm OTP (F11, e2e)', () => {
  let app: INestApplication<App>;
  let owner: DataSource;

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
  });

  function requestOtp(phone: string) {
    return request(app.getHttpServer())
      .post('/api/auth/otp/request')
      .send({ phone });
  }

  function register(payload: Record<string, unknown>) {
    return request(app.getHttpServer())
      .post('/api/auth/register')
      .send(payload);
  }

  it('đăng ký đủ 2 bước -> 201 có SĐT chuẩn hóa và số tài khoản', async () => {
    const phone84 = uniquePhone(); // 84XXXXXXXXX
    const phone0 = `0${phone84.slice(2)}`; // 0XXXXXXXXX — gửi dạng 0 để kiểm tra chuẩn hóa
    const otp = await requestOtp(phone0).expect(200);

    const reg = await register({
      fullName: 'Nguyễn Văn An SĐT',
      phone: phone0,
      otpCode: otp.body.debugCode,
      email: `reg-phone-${Date.now()}@example.com`,
      password: 'Password@123',
    }).expect(201);

    expect(reg.body).toEqual({
      id: expect.any(String),
      fullName: 'Nguyễn Văn An SĐT',
      phone: phone84,
      email: expect.any(String),
      accountNumber: expect.any(String),
    });
  });

  it('không gửi email -> 201, response email null', async () => {
    const reg = await registerCustomer(app, {
      fullName: 'Khách Không Email',
      email: null,
    });
    expect(reg.email).toBeNull();
  });

  it('sai otpCode -> 400 OTP_INVALID (một mã lỗi chung, không tiết lộ chi tiết)', async () => {
    const phone = uniquePhone();
    await requestOtp(phone).expect(200);

    const res = await register({
      fullName: 'Sai Mã',
      phone,
      otpCode: '000000',
      password: 'Password@123',
    }).expect(400);

    expect(res.body.code).toBe('OTP_INVALID');
  });

  it('sai 5 lần -> 423 OTP_ATTEMPTS_EXCEEDED; mã hết lượt thì mã ĐÚNG cũng bị chặn (phải xin mã mới)', async () => {
    const phone = uniquePhone();
    const otp = await requestOtp(phone).expect(200);
    const payload = {
      fullName: 'Quá Nhiều Lần',
      phone,
      password: 'Password@123',
    };

    for (let i = 1; i <= 4; i++) {
      const res = await register({ ...payload, otpCode: '111111' }).expect(400);
      expect(res.body.code).toBe('OTP_INVALID');
    }
    const fifth = await register({ ...payload, otpCode: '111111' }).expect(423);
    expect(fifth.body.code).toBe('OTP_ATTEMPTS_EXCEEDED');
    expect(fifth.body.details?.retryAfter).toBeUndefined();

    // mã đã chết: lần thứ 6 gửi ĐÚNG mã cũng không đăng ký được
    const sixth = await register({
      ...payload,
      otpCode: otp.body.debugCode,
    }).expect(423);
    expect(sixth.body.code).toBe('OTP_ATTEMPTS_EXCEEDED');
  });

  it('gửi song song 10 mã sai -> đúng 4 lần 400, 6 lần 423, attempts dừng ở 5; mã đúng sau đó vẫn chặn', async () => {
    // Tăng attempts phải diễn ra TRONG transaction đang giữ FOR UPDATE: nếu
    // tăng sau khi nhả khóa, mọi request trong hàng đợi đều đọc attempts cũ
    // và đều được so khớp mã — dò song song né được giới hạn 5 lần
    const phone = uniquePhone();
    const otp = await requestOtp(phone).expect(200);
    const payload = {
      fullName: 'Đoán Song Song',
      phone,
      password: 'Password@123',
      otpCode: '777777',
    };

    const statuses = (
      await Promise.all(Array.from({ length: 10 }, () => register(payload)))
    ).map((r) => r.status);
    expect(statuses.filter((s) => s === 400).length).toBe(4);
    expect(statuses.filter((s) => s === 423).length).toBe(6);

    // mã đúng gửi sau đợt song song vẫn bị chặn
    const correct = await register({
      ...payload,
      otpCode: otp.body.debugCode,
    }).expect(423);
    expect(correct.body.code).toBe('OTP_ATTEMPTS_EXCEEDED');

    const rows = await owner.query(
      `SELECT attempts FROM otp_codes WHERE phone = $1 ORDER BY created_at DESC LIMIT 1`,
      [phone],
    );
    expect(Number(rows[0].attempts)).toBe(5);
  });

  it('mã hết hạn -> 400 OTP_INVALID', async () => {
    const phone = uniquePhone();
    const otp = await requestOtp(phone).expect(200);

    // Đưa expires_at về quá khứ bằng owner DS (pattern F9)
    await owner.query(
      `UPDATE otp_codes SET expires_at = now() - interval '1 minute'
       WHERE phone = $1 AND consumed_at IS NULL`,
      [phone],
    );

    const res = await register({
      fullName: 'Mã Hết Hạn',
      phone,
      otpCode: otp.body.debugCode,
      password: 'Password@123',
    }).expect(400);
    expect(res.body.code).toBe('OTP_INVALID');
  });

  it('SĐT trùng do race -> 409 PHONE_ALREADY_EXISTS', async () => {
    // Xin mã cho SĐT còn trống, rồi chèn user trùng SĐT (mô phỏng race),
    // đăng ký với mã đúng sẽ đụng unique users_phone_key
    const phone = uniquePhone();
    const otp = await requestOtp(phone).expect(200);
    await owner.query(
      `INSERT INTO users (full_name, email, password_hash, phone)
       VALUES ('Người Đến Sau', NULL, 'not-a-real-hash', $1)`,
      [phone],
    );

    const res = await register({
      fullName: 'Người Đến Trước',
      phone,
      otpCode: otp.body.debugCode,
      password: 'Password@123',
    }).expect(409);
    expect(res.body.code).toBe('PHONE_ALREADY_EXISTS');
  });

  it('audit ghi auth_otp_verified và auth_register với metadata phone, không chứa mã OTP', async () => {
    const reg = await registerCustomer(app, { fullName: 'Khách Audit OTP' });

    const logs = await owner.query(
      `SELECT action, metadata FROM audit_logs
       WHERE target_id = $1 AND action IN ('auth_otp_verified', 'auth_register')
       ORDER BY created_at`,
      [reg.id],
    );
    expect(logs.map((r: { action: string }) => r.action)).toEqual([
      'auth_otp_verified',
      'auth_register',
    ]);
    for (const row of logs as Array<{ metadata: Record<string, unknown> }>) {
      expect(row.metadata.phone).toBe(reg.phone);
      expect(row.metadata).not.toHaveProperty('otpCode');
      expect(row.metadata).not.toHaveProperty('debugCode');
    }
  });
});
