// Dùng chung cho các script k6 trong thư mục này. Xem README.md cùng thư mục.
import http from 'k6/http';
import { check, fail } from 'k6';

export const BASE = (__ENV.BASE || 'https://localhost').replace(/\/$/, '');
export const API = `${BASE}/api`;
// Số thứ tự đợt user test (1 chữ số), để chạy seed lại không trùng SĐT với đợt trước
export const RUN = String(__ENV.RUN || '1').slice(0, 1);
export const USERS = Number(__ENV.USERS || 100);
export const PASSWORD = 'LoadTest@123';

export const JSON_HEADERS = { 'Content-Type': 'application/json' };

/** User test thứ i: email, SĐT cố định theo RUN và i, nên seed và load test tự khớp nhau. */
export function testUser(i) {
  const n = String(i).padStart(7, '0');
  return {
    email: `lt${RUN}-${i}@loadtest.local`,
    phone: `848${RUN}${n}`,
    fullName: `Load Test ${RUN}-${i}`,
  };
}

export function uuid() {
  // Đủ ngẫu nhiên cho Idempotency-Key, không cần thư viện ngoài
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function login(identifier, password) {
  const res = http.post(
    `${API}/auth/login`,
    JSON.stringify({ identifier, password }),
    { headers: JSON_HEADERS, tags: { name: 'login' } },
  );
  if (res.status !== 200) return null;
  return res.json('accessToken');
}

export function auth(token, extra = {}) {
  return { Authorization: `Bearer ${token}`, ...extra };
}

/** Tài khoản đầu tiên của user đang đăng nhập: { id, accountNumber, balance }. */
export function myAccount(token) {
  const res = http.get(`${API}/accounts/me`, {
    headers: auth(token),
    tags: { name: 'accounts_me' },
  });
  check(res, { 'accounts/me 200': (r) => r.status === 200 });
  const accounts = res.json();
  if (!Array.isArray(accounts) || accounts.length === 0) {
    fail(`Không lấy được tài khoản: ${res.status} ${res.body}`);
  }
  return accounts[0];
}
