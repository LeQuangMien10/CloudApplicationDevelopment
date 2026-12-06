import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EntityManager } from 'typeorm';

/**
 * Nạp CSV dữ liệu giả lập của phần AI (docs/phase2/ai.md mục 3.1) vào PostgreSQL, cho kiểm tra
 * khớp đặc trưng Python và SQL (mục 4).
 *
 * Dùng trong inRollback (test/support/fraud-fixtures.ts) bằng kết nối owner, không nạp vào DB dev:
 * - Chỉ INSERT nên không cần chế độ bảo trì sổ cái.
 * - Giữ nguyên id trong CSV, vì features_expected.csv tra theo transaction_id.
 * - Thời gian và số tiền truyền thẳng chuỗi CSV vào SQL, không qua Date hay number. Date chỉ giữ
 *   mili giây, fixture có các mốc ...59.999999Z đặt sát biên khung thời gian.
 * - Bỏ qua opening_balance: đặc trưng chỉ dùng balance_after của dòng sổ cái.
 */

export type AiCsvRow = Record<string, string>;

/** Đọc CSV đơn giản (không có dấu ngoặc kép, không có dấu phẩy trong giá trị), header làm key. */
export function readAiCsv(file: string): AiCsvRow[] {
  const [header, ...lines] = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line !== '');
  const columns = header.split(',');
  return lines.map((line) => {
    const values = line.split(',');
    return Object.fromEntries(columns.map((c, i) => [c, values[i] ?? '']));
  });
}

/** Chuỗi rỗng trong CSV là NULL trong DB. */
const orNull = (value: string): string | null => (value === '' ? null : value);

/** Nạp accounts.csv và transactions.csv trong dir, giao dịch theo đúng thứ tự trong file. */
export async function loadAiCsv(m: EntityManager, dir: string): Promise<void> {
  for (const a of readAiCsv(join(dir, 'accounts.csv'))) {
    const [{ id: userId }] = (await m.query(
      `INSERT INTO users (full_name, email, password_hash)
       VALUES ($1, $2, 'x') RETURNING id`,
      [`AI ${a.profile}`, `ai-${a.account_id}@test.local`],
    )) as { id: string }[];
    await m.query(
      `INSERT INTO accounts (id, user_id, account_number, created_at)
       VALUES ($1, $2, $3, $4::timestamptz)`,
      [a.account_id, userId, a.account_number, a.opened_at],
    );
  }

  for (const t of readAiCsv(join(dir, 'transactions.csv'))) {
    await m.query(
      `INSERT INTO transactions
         (id, type, status, from_account_id, to_account_id, amount, failure_reason, created_at)
       VALUES ($1, 'transfer', $2, $3, $4, $5, $6, $7::timestamptz)`,
      [
        t.transaction_id,
        t.status,
        t.from_account_id,
        t.to_account_id,
        t.amount,
        orNull(t.failure_reason),
        t.created_at,
      ],
    );
    if (t.status !== 'completed') continue;
    // Giao dịch completed có đủ debit và credit, như trigger EnforceTransferLedgerIntegrity yêu cầu
    await m.query(
      `INSERT INTO ledger_entries (transaction_id, account_id, direction, amount, balance_after)
       VALUES ($1, $2, 'debit', $4, $5), ($1, $3, 'credit', $4, $6)`,
      [
        t.transaction_id,
        t.from_account_id,
        t.to_account_id,
        t.amount,
        t.balance_after_from,
        t.balance_after_to,
      ],
    );
  }
  // Trigger cân sổ là DEFERRABLE INITIALLY DEFERRED, chỉ chạy lúc commit. Caller dùng inRollback
  // nên không bao giờ commit: ép kiểm tra ngay tại đây, sổ lệch thì nạp lỗi luôn. Phải đặt sau
  // khi nạp xong, vì giao dịch completed chỉ hợp lệ khi đã có dòng sổ cái.
  await m.query('SET CONSTRAINTS ALL IMMEDIATE');
}
