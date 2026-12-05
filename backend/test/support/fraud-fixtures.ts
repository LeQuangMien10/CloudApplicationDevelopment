import { randomUUID } from 'node:crypto';
import type { DataSource, EntityManager } from 'typeorm';

/**
 * Dựng dữ liệu cho e2e của F6 (đặc trưng, handler).
 *
 * Mọi dữ liệu dựng trong một transaction rồi rollback (inRollback), không để lại gì trong DB dev
 * và không làm đối soát F7 báo lệch. Trigger kiểm tra sổ cái của giao dịch completed chỉ chạy
 * lúc commit, nên giao dịch lịch sử không cần dòng sổ cái; giao dịch đang chấm thì có đủ.
 */

/**
 * Mốc t của giao dịch đang chấm: 16:30 UTC là 23:30 giờ Việt Nam.
 * Thời điểm các giao dịch khác ghi bằng interval so với mốc này, tính trong SQL.
 */
export const T = '2026-03-10T16:30:00Z';

/** Ném ra để rollback transaction dựng dữ liệu. */
class Rollback extends Error {}

/** Chạy fn trong transaction của dataSource rồi luôn rollback. Lỗi khác (kể cả assert) ném ra. */
export async function inRollback(
  dataSource: DataSource,
  fn: (m: EntityManager) => Promise<void>,
): Promise<void> {
  try {
    await dataSource.transaction(async (m) => {
      await fn(m);
      throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
}

/** Tạo user và tài khoản, mở tài khoản cách mốc t một khoảng (interval của PostgreSQL). */
export async function createAccount(
  m: EntityManager,
  openedBefore = '365 days',
): Promise<string> {
  const [{ id: userId }] = (await m.query(
    `INSERT INTO users (full_name, email, password_hash)
     VALUES ('E2E fraud', $1, 'x') RETURNING id`,
    [`e2e-fraud-${randomUUID()}@test.local`],
  )) as { id: string }[];
  const number = `99${String(Math.floor(Math.random() * 1e10)).padStart(10, '0')}`;
  const [{ id }] = (await m.query(
    `INSERT INTO accounts (user_id, account_number, created_at)
     VALUES ($1, $2, $3::timestamptz - $4::interval) RETURNING id`,
    [userId, number, T, openedBefore],
  )) as { id: string }[];
  return id;
}

/** Chèn giao dịch tại t + offset. Mặc định là chuyển khoản completed. */
export async function insertTransaction(
  m: EntityManager,
  from: string,
  to: string,
  amount: string,
  offset: string,
  opts: { status?: string; type?: string } = {},
): Promise<string> {
  const [{ id }] = (await m.query(
    `INSERT INTO transactions (type, status, from_account_id, to_account_id, amount, created_at)
     VALUES ($1, $2, $3, $4, $5, $6::timestamptz + $7::interval) RETURNING id`,
    [
      opts.type ?? 'transfer',
      opts.status ?? 'completed',
      from,
      to,
      amount,
      T,
      offset,
    ],
  )) as { id: string }[];
  return id;
}

/** Giao dịch đang chấm, kèm 2 dòng sổ cái. balanceAfter là số dư người gửi sau giao dịch. */
export async function insertScoredTransfer(
  m: EntityManager,
  from: string,
  to: string,
  amount: string,
  balanceAfter: string,
  offset = '0',
): Promise<string> {
  const id = await insertTransaction(m, from, to, amount, offset);
  await m.query(
    `INSERT INTO ledger_entries (transaction_id, account_id, direction, amount, balance_after)
     VALUES ($1, $2, 'debit', $4, $5), ($1, $3, 'credit', $4, $4)`,
    [id, from, to, amount, balanceAfter],
  );
  return id;
}
