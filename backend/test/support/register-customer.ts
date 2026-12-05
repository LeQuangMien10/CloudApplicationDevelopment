import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';

export interface RegisterCustomerOverrides {
  fullName?: string;
  /**
   * Bỏ trống: sinh email unique để đăng nhập bằng email được (thế giới F11
   * thuần chưa có đăng nhập bằng SĐT). `null`: cố ý không đặt email.
   */
  email?: string | null;
  phone?: string;
  password?: string;
  /** Header kèm request đăng ký (vd. X-Request-Id để kiểm tra audit). */
  headers?: Record<string, string>;
}

export interface RegisteredCustomer {
  id: string;
  fullName: string;
  /** SĐT E.164 không dấu như hệ thống đã chuẩn hóa. */
  phone: string;
  email: string | null;
  accountNumber: string;
  password: string;
}

/** SĐT unique đúng format 84 + 9 chữ số. */
export function uniquePhone(): string {
  return `84${String(Date.now()).slice(-9)}`;
}

/** Đăng ký customer qua đủ 2 bước OTP (e2e-env đặt OTP_SANDBOX=true). */
export async function registerCustomer(
  app: INestApplication<App>,
  overrides: RegisterCustomerOverrides = {},
): Promise<RegisteredCustomer> {
  const phone = overrides.phone ?? uniquePhone();
  const email =
    overrides.email === undefined
      ? `e2e-reg-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`
      : overrides.email;
  const password = overrides.password ?? 'Password@123';
  const fullName = overrides.fullName ?? 'Khách E2E';

  const otp = await request(app.getHttpServer())
    .post('/api/auth/otp/request')
    .send({ phone })
    .expect(200);
  const reg = await request(app.getHttpServer())
    .post('/api/auth/register')
    .set(overrides.headers ?? {})
    .send({
      fullName,
      phone,
      otpCode: otp.body.debugCode,
      email: email ?? undefined,
      password,
    })
    .expect(201);

  return {
    id: reg.body.id,
    fullName,
    phone: reg.body.phone,
    email: reg.body.email,
    accountNumber: reg.body.accountNumber,
    password,
  };
}
