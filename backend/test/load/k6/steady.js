// Load test tải đều bằng k6 (SRS: hiệu năng; demo "Load test with latency / error metrics").
//
// Mục tiêu SRS: 95% lệnh chuyển tiền dưới 300 ms, đọc dưới 200 ms, ở 60 request/giây
// (5 lần giờ cao điểm 12 request/giây). Chạy ở 3 mức: RATE=12, 60, 120.
//
// Tải mở (constant-arrival-rate): k6 gửi đúng RATE request mỗi giây dù server chậm,
// giống người dùng thật, khác test bắn dồn 1.000 lệnh của concurrent-transfers.ts.
// Tỷ lệ mặc định: 30% chuyển tiền, 40% xem số dư, 30% xem lịch sử.
//
// Biến môi trường:
//   USERS_FILE      file do `node test/load/k6-prepare.ts` tạo (bắt buộc)
//   BASE_URL        mặc định http://host.docker.internal:3000 (k6 chạy trong Docker)
//   RATE            request mỗi giây, mặc định 60
//   DURATION        mặc định 2m
//   HOT=1           mọi lệnh chuyển dồn vào một tài khoản (kịch bản tài khoản nóng của SRS)
//   TRANSFER_SHARE  tỷ lệ chuyển tiền, mặc định 0.3
//   SUMMARY_FILE    nơi ghi kết quả JSON, mặc định load-results/k6-summary.json
//
// Backend phải nới RATE_LIMIT_TRANSFER_PER_MIN khi chạy: 42 user giả lập gánh tải
// của rất nhiều người dùng thật, nên mỗi user vượt 30 lệnh/phút.
import http from 'k6/http';
import { check } from 'k6';
import { SharedArray } from 'k6/data';
import exec from 'k6/execution';

const BASE_URL = __ENV.BASE_URL || 'http://host.docker.internal:3000';
const RATE = Number(__ENV.RATE || 60);
const DURATION = __ENV.DURATION || '2m';
const HOT = __ENV.HOT === '1';
const TRANSFER_SHARE = Number(__ENV.TRANSFER_SHARE || 0.3);
const BALANCE_SHARE = (1 - TRANSFER_SHARE) * (4 / 7);
const SUMMARY_FILE = __ENV.SUMMARY_FILE || 'load-results/k6-summary.json';

if (!__ENV.USERS_FILE)
  throw new Error('Thiếu USERS_FILE (chạy k6-prepare.ts trước)');
const prepared = JSON.parse(open(__ENV.USERS_FILE));
const RUN_ID = prepared.runId;
const users = new SharedArray('users', () => prepared.users);

export const options = {
  scenarios: {
    steady: {
      executor: 'constant-arrival-rate',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: Math.max(20, RATE),
      maxVUs: Math.max(100, RATE * 10),
    },
  },
  thresholds: {
    'http_req_duration{type:transfer}': ['p(95)<300'],
    'http_req_duration{type:read}': ['p(95)<200'],
    http_req_failed: ['rate<0.01'],
  },
  summaryTrendStats: ['min', 'med', 'avg', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const pick = () => Math.floor(Math.random() * users.length);

// Mỗi lượt chạy một tiền tố key riêng: các lượt dùng chung file user, trùng key với
// nội dung khác thì backend trả 409 IDEMPOTENCY_CONFLICT (đúng thiết kế chống trùng)
export function setup() {
  return { keyPrefix: `k6-${Date.now().toString(36)}` };
}

let reported = 0;
/** In mã lỗi của vài request thất bại đầu tiên mỗi VU, để biết lỗi do đâu. */
function reportFailure(res, label) {
  if (reported >= 3) return;
  reported++;
  let code = '';
  try {
    code = res.json('code') || '';
  } catch {
    code = res.error || '';
  }
  console.warn(`${label} lỗi HTTP ${res.status} ${code}`);
}

function transfer(fromIndex, keyPrefix) {
  const from = users[fromIndex];
  let toIndex = HOT ? 0 : pick();
  if (toIndex === fromIndex) toIndex = (fromIndex + 1) % users.length;
  const amount = (10 + Math.floor(Math.random() * 41)) * 1000;
  const res = http.post(
    `${BASE_URL}/api/transactions/transfer`,
    JSON.stringify({
      fromAccountId: from.accountId,
      toAccountNumber: users[toIndex].accountNumber,
      amount: `${amount}.00`,
      description: `K6 ${RUN_ID}`,
    }),
    {
      headers: {
        Authorization: `Bearer ${from.token}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `${keyPrefix}-${exec.scenario.iterationInTest}`,
      },
      tags: { type: 'transfer', name: 'POST /transactions/transfer' },
    },
  );
  if (!check(res, { 'chuyển tiền 201': (r) => r.status === 201 }))
    reportFailure(res, 'Chuyển tiền');
}

function read(index, path, name) {
  const res = http.get(`${BASE_URL}${path}`, {
    headers: { Authorization: `Bearer ${users[index].token}` },
    tags: { type: 'read', name },
  });
  if (!check(res, { 'đọc 200': (r) => r.status === 200 }))
    reportFailure(res, name);
}

export default function (data) {
  const index = pick();
  const r = Math.random();
  if (r < TRANSFER_SHARE) transfer(index, data.keyPrefix);
  else if (r < TRANSFER_SHARE + BALANCE_SHARE)
    read(index, '/api/accounts/me', 'GET /accounts/me');
  else read(index, '/api/transactions?limit=20', 'GET /transactions');
}

/** Rút gọn kết quả: p50/p95/p99 theo loại request, tỷ lệ lỗi, throughput. */
export function handleSummary(data) {
  const m = data.metrics;
  const trend = (name) => {
    const v = m[name] && m[name].values;
    if (!v) return null;
    const r2 = (x) => Math.round(x * 100) / 100;
    return {
      min: r2(v.min),
      p50: r2(v.med),
      avg: r2(v.avg),
      p90: r2(v['p(90)']),
      p95: r2(v['p(95)']),
      p99: r2(v['p(99)']),
      max: r2(v.max),
    };
  };
  const thresholds = {};
  for (const [name, metric] of Object.entries(m)) {
    if (metric.thresholds) {
      for (const [expr, t] of Object.entries(metric.thresholds)) {
        thresholds[`${name} ${expr}`] = t.ok;
      }
    }
  }
  const summary = {
    runId: RUN_ID,
    config: {
      baseUrl: BASE_URL,
      rate: RATE,
      duration: DURATION,
      hot: HOT,
      transferShare: TRANSFER_SHARE,
    },
    requests: m.http_reqs.values.count,
    throughputPerSec: Math.round(m.http_reqs.values.rate * 100) / 100,
    failedRate: m.http_req_failed.values.rate,
    droppedIterations: m.dropped_iterations
      ? m.dropped_iterations.values.count
      : 0,
    maxVUs: m.vus_max.values.max,
    latencyMs: {
      transfer: trend('http_req_duration{type:transfer}'),
      read: trend('http_req_duration{type:read}'),
      all: trend('http_req_duration'),
    },
    checks: m.checks ? { passRate: m.checks.values.rate } : null,
    thresholds,
  };
  const line = (label, t) =>
    t
      ? `${label}: p50 ${t.p50} ms, p95 ${t.p95} ms, p99 ${t.p99} ms, max ${t.max} ms`
      : `${label}: không có`;
  const text = [
    `[${RUN_ID}] RATE=${RATE}/s DURATION=${DURATION}${HOT ? ' HOT' : ''}`,
    `  ${summary.requests} request, ${summary.throughputPerSec}/s, lỗi ${(summary.failedRate * 100).toFixed(2)}%, bỏ lượt ${summary.droppedIterations}, VU tối đa ${summary.maxVUs}`,
    `  ${line('Chuyển tiền', summary.latencyMs.transfer)}`,
    `  ${line('Đọc', summary.latencyMs.read)}`,
    ...Object.entries(thresholds).map(
      ([k, ok]) => `  ${ok ? 'ĐẠT ' : 'TRƯỢT'} ${k}`,
    ),
    '',
  ].join('\n');
  return { stdout: text, [SUMMARY_FILE]: JSON.stringify(summary, null, 2) };
}
