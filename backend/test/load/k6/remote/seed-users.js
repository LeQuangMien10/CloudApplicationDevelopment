// Tạo USERS user test và nạp tiền cho mỗi người. Chạy MỘT lần trước khi load test.
// Đi qua API thật (đăng ký 2 bước OTP, operator nạp tiền) để sổ cái luôn cân.
//
// Cần trên server, tạm thời: OTP_SANDBOX=true (API trả mã OTP), RATE_LIMIT_OTP_PER_MIN và
// RATE_LIMIT_LOGIN_PER_MIN nâng cao. Xem README.md cùng thư mục. Chạy lại an toàn: user đã có thì bỏ qua.
//
//   k6 run -e BASE=https://localhost -e USERS=100 backend/test/load/k6/remote/seed-users.js
import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';
import {
  API,
  JSON_HEADERS,
  PASSWORD,
  USERS,
  auth,
  login,
  myAccount,
  testUser,
  uuid,
} from './lib.js';

const DEPOSIT = __ENV.DEPOSIT || '100000000.00'; // 100 triệu mỗi user, dưới hạn mức 1 tỷ/lần
const created = new Counter('users_created');
const existed = new Counter('users_existed');

export const options = {
  insecureSkipTLSVerify: true, // https://localhost dùng chứng chỉ tự ký
  scenarios: {
    seed: {
      executor: 'per-vu-iterations',
      vus: 1, // tuần tự, tránh dồn request OTP
      iterations: USERS,
      maxDuration: '30m',
    },
  },
  thresholds: { checks: ['rate==1'] },
};

export function setup() {
  const operatorToken = login(
    __ENV.OPERATOR_EMAIL || 'operator@bank.local',
    __ENV.OPERATOR_PASSWORD || 'Staff@123',
  );
  if (!operatorToken) throw new Error('Operator không đăng nhập được');
  return { operatorToken };
}

export default function ({ operatorToken }) {
  const i = __ITER + 1;
  const u = testUser(i);

  let token = login(u.email, PASSWORD);
  if (token) {
    existed.add(1);
    return;
  }

  const otp = http.post(`${API}/auth/otp/request`, JSON.stringify({ phone: u.phone }), {
    headers: JSON_HEADERS,
  });
  const otpCode = otp.status === 200 ? otp.json('debugCode') : null;
  if (!check(otp, { 'có mã OTP (cần OTP_SANDBOX=true)': () => !!otpCode })) {
    console.error(`User ${i}: xin OTP ${otp.status} ${otp.body}`);
    return;
  }

  const reg = http.post(
    `${API}/auth/register`,
    JSON.stringify({ fullName: u.fullName, phone: u.phone, email: u.email, otpCode, password: PASSWORD }),
    { headers: JSON_HEADERS },
  );
  if (!check(reg, { 'đăng ký 201': (r) => r.status === 201 })) {
    console.error(`User ${i}: đăng ký ${reg.status} ${reg.body}`);
    return;
  }

  token = login(u.email, PASSWORD);
  const account = myAccount(token);
  const dep = http.post(
    `${API}/operator/accounts/${account.id}/deposit`,
    JSON.stringify({ amount: DEPOSIT, content: 'Nạp tiền cho load test' }),
    { headers: auth(operatorToken, { ...JSON_HEADERS, 'Idempotency-Key': uuid() }) },
  );
  check(dep, { 'nạp tiền 2xx': (r) => r.status >= 200 && r.status < 300 });
  created.add(1);
}
