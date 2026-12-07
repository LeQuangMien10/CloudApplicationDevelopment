/**
 * Test chuyển tiền đồng thời (tuần 10): 1.000 lệnh chuyển khoản gửi cùng lúc,
 * sau đó kiểm tra tổng số dư, số giao dịch, đối soát và số deadlock.
 *
 * Chạy (backend và DB đang chạy, DB đã migrate và seed):
 *   npm run load:concurrent
 *
 * Không đi qua đăng ký, đăng nhập: user và tài khoản ghi thẳng vào DB bằng
 * DB_APP_USER, token ký bằng JWT_SECRET của backend. Tiền nạp qua API nạp tiền
 * của Operator để có đủ sổ cái, audit log, đối soát mới trả ok.
 *
 * Script ghi dữ liệu vào DB nên chỉ chạy khi DB và backend ở localhost,
 * trừ khi đặt LOAD_ALLOW_REMOTE=true.
 */
import { createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import bcrypt from 'bcrypt';
import { config as loadEnv } from 'dotenv';
import pg from 'pg';

/** 50 user gửi, mỗi user 20 lệnh: dưới 30 lệnh/phút, không phải nới RATE_LIMIT_TRANSFER_PER_MIN. */
export const SENDER_COUNT = 50;
/** Số user gửi có ít tiền, để có giao dịch failed INSUFFICIENT_FUNDS khi đang tranh khóa. */
export const LOW_BALANCE_SENDER_COUNT = 8;
export const SENDER_DEPOSIT = '100000000.00';
export const LOW_BALANCE_DEPOSIT = '50000.00';
/** Token tự ký chỉ cần sống hết một lần chạy. */
const TOKEN_TTL_SECONDS = 30 * 60;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export type AccountGroup = 'sender' | 'low-balance' | 'hot';

export interface LoadAccount {
  group: AccountGroup;
  userId: string;
  accountId: string;
  accountNumber: string;
  /** JWT của chủ tài khoản. Tài khoản nhận nóng không gửi lệnh nào nên không cần. */
  token: string | null;
}

export interface LoadConfig {
  runId: string;
  baseUrl: string;
  jwtSecret: string;
  db: pg.ClientConfig;
}

/** Nhãn của lần chạy, dùng trong email user, nội dung nạp tiền và mô tả giao dịch. */
export function newRunId(now = new Date()): string {
  const stamp = now.toISOString().replace(/\D/g, '').slice(0, 14);
  return `${stamp}-${randomBytes(2).toString('hex')}`;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): LoadConfig {
  const jwtSecret = env.JWT_SECRET;
  if (!jwtSecret) {
    throw new Error('Thiếu JWT_SECRET: phải trùng với JWT_SECRET của backend');
  }
  return {
    runId: newRunId(),
    baseUrl: (
      env.LOAD_BASE_URL ?? `http://localhost:${env.PORT ?? 3000}`
    ).replace(/\/+$/, ''),
    jwtSecret,
    // Cùng mặc định với buildDataSourceOptions(env, 'app')
    db: {
      host: env.DB_HOST ?? 'localhost',
      port: Number(env.DB_PORT ?? 5433),
      user: env.DB_APP_USER ?? 'bank_app',
      password: env.DB_APP_PASSWORD ?? 'bank_app_dev_password',
      database: env.DB_NAME ?? 'banking',
    },
  };
}

/** Chặn chạy nhầm vào DB hay backend thật: script tạo user và nạp tiền. */
export function assertLocalTarget(config: LoadConfig, allowRemote: boolean) {
  if (allowRemote) return;
  const apiHost = new URL(config.baseUrl).hostname;
  const dbHost = config.db.host ?? 'localhost';
  if (!LOCAL_HOSTS.has(apiHost) || !LOCAL_HOSTS.has(dbHost)) {
    throw new Error(
      `Chỉ chạy với backend và DB ở localhost (đang là ${apiHost}, ${dbHost}). ` +
        'Chắc chắn đây là môi trường test thì đặt LOAD_ALLOW_REMOTE=true',
    );
  }
}

/** JWT HS256 cùng payload với AuthService.login(): { sub, role }. */
export function signJwt(
  secret: string,
  payload: { sub: string; role: string },
  now = Math.floor(Date.now() / 1000),
): string {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    ...payload,
    iat: now,
    exp: now + TOKEN_TTL_SECONDS,
  })}`;
  const signature = createHmac('sha256', secret)
    .update(body)
    .digest('base64url');
  return `${body}.${signature}`;
}

/** Số tài khoản 12 chữ số, chữ số đầu khác 0, giống generateAccountNumber(). */
function randomAccountNumber(): string {
  let s = String(randomInt(1, 10));
  for (let i = 0; i < 11; i++) s += String(randomInt(0, 10));
  return s;
}

/**
 * Tạo user customer và tài khoản ACTIVE số dư 0 trong một transaction.
 * Mật khẩu là hash của chuỗi ngẫu nhiên: không ai đăng nhập được bằng user này.
 */
export async function createLoadAccounts(
  client: pg.Client,
  config: LoadConfig,
): Promise<LoadAccount[]> {
  const groups: AccountGroup[] = [
    ...Array<AccountGroup>(SENDER_COUNT - LOW_BALANCE_SENDER_COUNT).fill(
      'sender',
    ),
    ...Array<AccountGroup>(LOW_BALANCE_SENDER_COUNT).fill('low-balance'),
    'hot',
  ];
  const passwordHash = await bcrypt.hash(randomUUID(), 4);
  const accounts: LoadAccount[] = [];

  await client.query('BEGIN');
  try {
    for (const [i, group] of groups.entries()) {
      const { rows: users } = await client.query<{ id: string }>(
        `INSERT INTO users (full_name, email, password_hash)
         VALUES ($1, $2, $3) RETURNING id`,
        [
          `Load test ${i + 1}`,
          `load-${config.runId}-${i + 1}@example.com`,
          passwordHash,
        ],
      );
      const userId = users[0].id;

      // Trùng số tài khoản thì sinh lại, không để lỗi làm hỏng cả transaction
      let account: { id: string; account_number: string } | undefined;
      while (!account) {
        const { rows } = await client.query<{
          id: string;
          account_number: string;
        }>(
          `INSERT INTO accounts (user_id, account_number) VALUES ($1, $2)
           ON CONFLICT (account_number) DO NOTHING
           RETURNING id, account_number`,
          [userId, randomAccountNumber()],
        );
        account = rows[0];
      }

      accounts.push({
        group,
        userId,
        accountId: account.id,
        accountNumber: account.account_number,
        token:
          group === 'hot'
            ? null
            : signJwt(config.jwtSecret, { sub: userId, role: 'customer' }),
      });
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
  return accounts;
}

/** Operator đầu tiên còn hoạt động (seed tạo operator@bank.local). */
export async function findOperatorToken(
  client: pg.Client,
  config: LoadConfig,
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT id FROM users WHERE role = 'operator' AND status = 'active'
     ORDER BY created_at LIMIT 1`,
  );
  if (rows.length === 0) {
    throw new Error('Không có Operator nào trong DB, chạy npm run seed trước');
  }
  return signJwt(config.jwtSecret, { sub: rows[0].id, role: 'operator' });
}

export function depositAmountFor(group: AccountGroup): string | null {
  if (group === 'sender') return SENDER_DEPOSIT;
  if (group === 'low-balance') return LOW_BALANCE_DEPOSIT;
  return null;
}

/**
 * Nạp tiền lần lượt qua POST /api/operator/accounts/:id/deposit. Không nạp song song:
 * mọi lệnh nạp đều khóa tài khoản quỹ nên song song cũng không nhanh hơn.
 */
export async function depositAll(
  config: LoadConfig,
  operatorToken: string,
  accounts: LoadAccount[],
): Promise<void> {
  for (const account of accounts) {
    const amount = depositAmountFor(account.group);
    if (!amount) continue;
    const res = await fetch(
      `${config.baseUrl}/api/operator/accounts/${account.accountId}/deposit`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${operatorToken}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': randomUUID(),
        },
        body: JSON.stringify({ amount, content: `LOADTEST ${config.runId}` }),
      },
    );
    if (res.status !== 201) {
      // 401: JWT_SECRET khác backend. 404: backend đang dùng DB khác với script
      throw new Error(
        `Nạp tiền vào ${account.accountNumber} lỗi HTTP ${res.status}: ${await res.text()}`,
      );
    }
  }
}

/** Gọi được backend thì mới ghi DB, tránh để lại user không có tiền khi sai địa chỉ. */
export async function assertBackendUp(config: LoadConfig): Promise<void> {
  const url = `${config.baseUrl}/api/health`;
  let status: number;
  try {
    status = (await fetch(url)).status;
  } catch (err) {
    // ECONNREFUSED đến dưới dạng AggregateError, message rỗng, chỉ có code
    const cause = (err as { cause?: { code?: string; message?: string } })
      .cause;
    throw new Error(
      `Không gọi được ${url} (${cause?.code || cause?.message || String(err)}). ` +
        'Đặt LOAD_BASE_URL nếu backend không chạy ở cổng PORT',
    );
  }
  if (status !== 200) throw new Error(`${url} trả HTTP ${status}`);
}

async function main() {
  loadEnv({ path: ['.env', '../.env'], quiet: true });
  const config = loadConfig();
  assertLocalTarget(config, process.env.LOAD_ALLOW_REMOTE === 'true');
  await assertBackendUp(config);

  const client = new pg.Client(config.db);
  await client.connect();
  try {
    const accounts = await createLoadAccounts(client, config);
    await depositAll(config, await findOperatorToken(client, config), accounts);
    console.log(
      `[${config.runId}] Đã tạo ${accounts.length} tài khoản và nạp tiền qua ${config.baseUrl}`,
    );
  } finally {
    await client.end();
  }
}

// Chỉ chạy khi gọi trực tiếp bằng node, không chạy khi spec import các hàm ở trên
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    await main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
