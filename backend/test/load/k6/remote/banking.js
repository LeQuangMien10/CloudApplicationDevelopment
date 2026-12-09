// Load test theo mức tải: 1× = 12 rps (giờ cao điểm, BRD mục 4), 5× = 60 rps (mục tiêu SRS),
// 10× = 120 rps. Mỗi lần chạy một mức, tốc độ cố định (constant-arrival-rate) để đo độ trễ
// ở đúng lưu lượng đó, không phụ thuộc server nhanh hay chậm.
//
//   k6 run -e BASE=https://insecurebanking.duckdns.org -e RATE=60 -e LABEL=5x backend/test/load/k6/remote/banking.js
//
// Biến: BASE, RATE (request/giây), DURATION (mặc định 5m), USERS (khớp seed-users.js), RUN, LABEL.
// Kết quả: load-results/remote-<LABEL>-summary.json và in bảng tóm tắt. Xem README.md cùng thư mục.
import http from 'k6/http';
import { check } from 'k6';
import { API, JSON_HEADERS, PASSWORD, USERS, auth, login, myAccount, testUser, uuid } from './lib.js';

const RATE = Number(__ENV.RATE || 12);
const DURATION = __ENV.DURATION || '5m';
const LABEL = __ENV.LABEL || `${RATE}rps`;
const AMOUNT = __ENV.AMOUNT || '1000.00';

export const options = {
  insecureSkipTLSVerify: true,
  setupTimeout: '5m',
  scenarios: {
    load: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: Math.max(10, RATE * 2),
      maxVUs: Math.max(50, RATE * 10),
    },
  },
  // SLO (docs/srs, docs/phase-cloud/slo.md). k6 đo cả thời gian mạng từ máy chạy k6 tới server;
  // độ trễ phía server lấy ở Grafana để so với SLO cho đúng.
  thresholds: {
    'http_req_duration{name:transfer}': ['p(95)<300'],
    'http_req_duration{type:read}': ['p(95)<200'],
    'http_req_failed{scenario:load}': ['rate<0.01'],
    'checks{scenario:load}': ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export function setup() {
  const users = [];
  for (let i = 1; i <= USERS; i++) {
    const u = testUser(i);
    const token = login(u.email, PASSWORD);
    if (!token) continue;
    const acc = myAccount(token);
    users.push({ token, accountId: acc.id, accountNumber: acc.accountNumber });
  }
  if (users.length < 2) {
    throw new Error(
      `Chỉ đăng nhập được ${users.length}/${USERS} user. Chạy seed-users.js trước, ` +
        'và nâng RATE_LIMIT_LOGIN_PER_MIN trên server (xem README.md cùng thư mục)',
    );
  }
  console.log(`Đăng nhập ${users.length}/${USERS} user, chạy ${RATE} rps trong ${DURATION}`);
  return { users };
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

// Tỷ lệ: 35% xem tài khoản, 25% lịch sử, 10% tra cứu người nhận, 30% chuyển tiền
export default function ({ users }) {
  const me = pick(users);
  const r = Math.random();

  if (r < 0.35) {
    const res = http.get(`${API}/accounts/me`, {
      headers: auth(me.token),
      tags: { name: 'accounts_me', type: 'read' },
    });
    check(res, { 'accounts/me 200': (x) => x.status === 200 });
  } else if (r < 0.6) {
    const res = http.get(`${API}/transactions?limit=20`, {
      headers: auth(me.token),
      tags: { name: 'transactions_list', type: 'read' },
    });
    check(res, { 'transactions 200': (x) => x.status === 200 });
  } else if (r < 0.7) {
    const other = pick(users);
    const res = http.get(`${API}/accounts/lookup/${other.accountNumber}`, {
      headers: auth(me.token),
      tags: { name: 'account_lookup', type: 'read' },
    });
    check(res, { 'lookup 200': (x) => x.status === 200 });
  } else {
    let to = pick(users);
    while (to.accountId === me.accountId) to = pick(users);
    const res = http.post(
      `${API}/transactions/transfer`,
      JSON.stringify({ fromAccountId: me.accountId, toAccountNumber: to.accountNumber, amount: AMOUNT }),
      {
        headers: auth(me.token, { ...JSON_HEADERS, 'Idempotency-Key': uuid() }),
        tags: { name: 'transfer', type: 'write' },
      },
    );
    check(res, { 'transfer 201': (x) => x.status === 201 });
  }
}

// Ghi JSON đầy đủ cho Miền phân tích, in bảng ngắn các số cần đưa vào báo cáo
export function handleSummary(data) {
  const m = data.metrics;
  const ms = (name, stat) => {
    const v = m[name] && m[name].values[stat];
    return v === undefined ? '-' : `${v.toFixed(1)} ms`;
  };
  const pct = (name) => {
    const v = m[name] && m[name].values.rate;
    return v === undefined ? '-' : `${(v * 100).toFixed(2)}%`;
  };
  const ok = (name) => {
    const t = m[name] && m[name].thresholds;
    if (!t) return '';
    return Object.values(t).every((x) => x.ok) ? 'ĐẠT' : 'KHÔNG ĐẠT';
  };
  const reqs = m.http_reqs ? m.http_reqs.values : { count: 0, rate: 0 };
  const lines = [
    '',
    `Load test ${LABEL}: mục tiêu ${RATE} rps, thực tế ${reqs.rate.toFixed(1)} rps, ${reqs.count} request`,
    `  Chuyển tiền  p95 ${ms('http_req_duration{name:transfer}', 'p(95)')}  p99 ${ms('http_req_duration{name:transfer}', 'p(99)')}  (SLO < 300 ms) ${ok('http_req_duration{name:transfer}')}`,
    `  Đọc          p95 ${ms('http_req_duration{type:read}', 'p(95)')}  p99 ${ms('http_req_duration{type:read}', 'p(99)')}  (SLO < 200 ms) ${ok('http_req_duration{type:read}')}`,
    `  Tỷ lệ lỗi    ${pct('http_req_failed{scenario:load}')}  (SLO < 1%) ${ok('http_req_failed{scenario:load}')}`,
    `  Check đúng   ${pct('checks{scenario:load}')}`,
    `  VU tối đa    ${m.vus_max ? m.vus_max.values.max : '-'}, request bị bỏ vì thiếu VU: ${m.dropped_iterations ? m.dropped_iterations.values.count : 0}`,
    `  Chi tiết: load-results/remote-${LABEL}-summary.json`,
    '',
  ];
  return {
    [`load-results/remote-${LABEL}-summary.json`]: JSON.stringify(data, null, 2),
    stdout: lines.join('\n'),
  };
}
