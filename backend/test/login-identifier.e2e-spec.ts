import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types.js';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { setupApp } from '../src/app.setup.js';
import { openOwnerDataSource } from './support/owner-data-source.js';
import { registerCustomer } from './support/register-customer.js';

// Cần PostgreSQL đã chạy migration + seed: npm run db:reset hoặc migration:run + seed
describe('Đăng nhập bằng email hoặc số điện thoại (F12, e2e)', () => {
  let app: INestApplication<App>;
  let owner: DataSource;
  let savedLoginLimit: string | undefined;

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
    if (savedLoginLimit !== undefined) {
      process.env.RATE_LIMIT_LOGIN_PER_MIN = savedLoginLimit;
    }
  });

  function login(identifier: string, password: string) {
    return request(app.getHttpServer())
      .post('/api/auth/login')
      .send({ identifier, password });
  }

  /** SĐT unique đúng format 84 + 9 chữ số. */
  function newPhone(prefix = '84') {
    return `${prefix}${String(Date.now()).slice(-9)}`;
  }

  it('đăng nhập bằng SĐT khách seed, gửi dạng 090... -> 200 có token', async () => {
    const res = await login('0901234567', 'Password@123').expect(200);
    expect(res.body.accessToken).toBeTruthy();
    expect(res.body.expiresIn).toBe(900);
  });

  it('đăng nhập bằng email staff seed -> 200 (staff không có SĐT)', async () => {
    const res = await login('operator@bank.local', 'Staff@123').expect(200);
    expect(res.body.accessToken).toBeTruthy();
  });

  it('sai mật khẩu -> 401 message mới "Email, số điện thoại hoặc mật khẩu không đúng"', async () => {
    const res = await login('0901234567', 'Sai@123').expect(401);
    expect(res.body.code).toBe('INVALID_CREDENTIALS');
    expect(res.body.message).toBe(
      'Email, số điện thoại hoặc mật khẩu không đúng',
    );
  });

  it('sai 5 lần theo SĐT -> đúng mật khẩu vẫn 423; audit ghi metadata.identifier đã chuẩn hóa', async () => {
    const phone = newPhone();
    await registerCustomer(app, { fullName: 'Khách F12', phone });

    for (let i = 0; i < 5; i++) {
      await login(phone, 'SaiMatKhau@1').expect(401);
    }

    const locked = await login(phone, 'Password@123').expect(423);
    expect(locked.body.code).toBe('LOGIN_TEMPORARILY_LOCKED');
    expect(locked.body.details.retryAfter).toBeGreaterThan(0);
    expect(locked.body.details.retryAfter).toBeLessThanOrEqual(900);

    const logs = await owner.query(
      `SELECT metadata FROM audit_logs WHERE action = 'auth_login_locked'
       AND metadata->>'identifier' = $1`,
      [phone],
    );
    expect(logs.length).toBeGreaterThan(0);
    expect(logs[0].metadata.retryAfter).toBeGreaterThan(0);
  });

  it('né khóa bằng đổi định dạng SĐT không được: 4 sai dạng 090 + 1 sai dạng +84 -> đúng mật khẩu vẫn 423', async () => {
    const phone84 = newPhone();
    const phone0 = `0${phone84.slice(2)}`;
    await registerCustomer(app, {
      fullName: 'Khách Đổi Format',
      phone: phone84,
    });

    for (let i = 0; i < 4; i++) {
      await login(phone0, 'SaiMatKhau@1').expect(401);
    }
    // dạng +84 phải trùng bucket với dạng 090 — lần sai thứ 5
    await login(`+${phone84}`, 'SaiMatKhau@1').expect(401);

    await login(phone84, 'Password@123').expect(423);
  });

  it('một tài khoản một bộ đếm: sai 5 lần qua email -> đăng nhập đúng qua SĐT cũng 423, và ngược lại', async () => {
    const viaEmail = await registerCustomer(app, {
      fullName: 'Khách Hai Định Danh',
    });
    for (let i = 0; i < 5; i++) {
      await login(viaEmail.email!, 'SaiMatKhau@1').expect(401);
    }
    await login(`0${viaEmail.phone.slice(2)}`, 'Password@123').expect(423);

    const viaPhone = await registerCustomer(app, {
      fullName: 'Khách Hai Định Danh 2',
    });
    for (let i = 0; i < 5; i++) {
      await login(viaPhone.phone, 'SaiMatKhau@1').expect(401);
    }
    await login(viaPhone.email!, 'Password@123').expect(423);
  });

  it('vượt throttle đăng nhập theo IP -> 429 RATE_LIMITED', async () => {
    // X-Forwarded-For riêng cho bucket trống (pattern login-ip-rate-limit của F9)
    savedLoginLimit = process.env.RATE_LIMIT_LOGIN_PER_MIN;
    process.env.RATE_LIMIT_LOGIN_PER_MIN = '2';
    const ip = `198.51.100.${(Date.now() % 200) + 10}`;
    try {
      for (let i = 0; i < 2; i++) {
        await login(`no-such-${Date.now()}-${i}@example.com`, 'Sai@123')
          .set('X-Forwarded-For', ip)
          .expect(401);
      }
      const third = await login(
        `no-such-${Date.now()}-3@example.com`,
        'Sai@123',
      )
        .set('X-Forwarded-For', ip)
        .expect(429);
      expect(third.body.code).toBe('RATE_LIMITED');
      expect(third.body.details.retryAfter).toBeGreaterThan(0);
    } finally {
      if (savedLoginLimit === undefined)
        delete process.env.RATE_LIMIT_LOGIN_PER_MIN;
      else process.env.RATE_LIMIT_LOGIN_PER_MIN = savedLoginLimit;
      savedLoginLimit = undefined;
    }
  });

  it('khách đăng ký không email -> đăng nhập bằng SĐT -> /me trả email null và phone', async () => {
    const reg = await registerCustomer(app, {
      fullName: 'Khách Không Email F12',
      email: null,
    });

    const res = await login(reg.phone, reg.password).expect(200);
    const me = await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${res.body.accessToken}`)
      .expect(200);

    expect(me.body.email).toBeNull();
    expect(me.body.phone).toBe(reg.phone);
    expect(me.body.fullName).toBe('Khách Không Email F12');
  });
});
