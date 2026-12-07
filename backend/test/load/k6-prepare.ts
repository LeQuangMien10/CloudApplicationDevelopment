/**
 * Chuẩn bị dữ liệu cho load test k6 (SRS: hiệu năng, "Load test with latency / error metrics").
 *
 * Tạo user và tài khoản giống test chuyển tiền đồng thời (concurrent-transfers.ts):
 * ghi thẳng vào DB, nạp tiền qua API nạp tiền của Operator, token tự ký bằng JWT_SECRET.
 * Chỉ dùng 42 tài khoản nhóm `sender` (mỗi tài khoản 100 triệu). Ghi danh sách token
 * và số tài khoản ra file JSON để k6 đọc. Không đi qua đăng nhập: load test đo luồng
 * nghiệp vụ, rate limit đăng nhập 5 lần/phút sẽ chặn trước khi tạo được tải.
 *
 * Chạy: node test/load/k6-prepare.ts  (backend đang chạy, cùng .env)
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';
import pg from 'pg';
import {
  assertBackendUp,
  assertLocalTarget,
  createLoadAccounts,
  depositAll,
  findStaffToken,
  loadConfig,
} from './concurrent-transfers.ts';

async function main() {
  loadEnv({ path: ['.env', '../.env'], quiet: true });
  const config = loadConfig();
  assertLocalTarget(config, process.env.LOAD_ALLOW_REMOTE === 'true');
  await assertBackendUp(config);

  const client = new pg.Client(config.db);
  await client.connect();
  try {
    const accounts = await createLoadAccounts(client, config);
    const operatorToken = await findStaffToken(client, config, 'operator');
    await depositAll(config, operatorToken, accounts);

    const users = accounts
      .filter((a) => a.group === 'sender')
      .map((a) => ({
        token: a.token,
        accountId: a.accountId,
        accountNumber: a.accountNumber,
      }));
    const dir = resolve(process.env.LOAD_RESULTS_DIR ?? 'load-results');
    await mkdir(dir, { recursive: true });
    const file = join(dir, `k6-users-${config.runId}.json`);
    await writeFile(
      file,
      JSON.stringify({ runId: config.runId, users }, null, 2),
    );
    console.log(
      `[${config.runId}] Đã tạo ${users.length} tài khoản, mỗi tài khoản 100 triệu. File cho k6: ${file}`,
    );
  } finally {
    await client.end();
  }
}

try {
  await main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
