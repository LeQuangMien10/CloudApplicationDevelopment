import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMaintenance } from '../src/database/maintenance.js';
import { openOwnerDataSource } from './support/owner-data-source.js';

// Chạy bằng user owner (ledger_maintainer + audit_maintainer) như khi bảo trì thật
describe('Bảo trì có vết audit (e2e, chạy bằng owner)', () => {
  let owner: DataSource;

  beforeAll(async () => {
    owner = await openOwnerDataSource();
  });

  afterAll(async () => {
    await owner.destroy();
  });

  it('scope audit: chạy SQL trong transaction có bật audit_maintenance và ghi vết audit', async () => {
    const operator = `e2e-maint-${Date.now()}`;
    const res = await runMaintenance(
      {
        scope: 'audit',
        file: 'ops.sql',
        sql: 'SELECT 1 AS ok;',
        reason: 'e2e kiểm tra vết audit',
        operator,
      },
      owner,
    );
    expect(res).toEqual({ ok: true });

    const logs = await owner.query(
      `SELECT metadata FROM audit_logs WHERE action = 'audit_maintenance_used'
       AND metadata->>'operator' = $1`,
      [operator],
    );
    expect(logs).toHaveLength(1);
    expect(logs[0].metadata).toMatchObject({
      scope: 'audit',
      reason: 'e2e kiểm tra vết audit',
      file: 'ops.sql',
      fileSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
  });

  it('SQL lỗi giữa chừng -> rollback toàn bộ: dữ liệu giữ nguyên, không để lại vết audit', async () => {
    const operator = `e2e-maint-fail-${Date.now()}`;
    // lấy một dòng sổ cái thật, sửa giá trị rồi gây lỗi — sau rollback dòng phải nguyên vẹn
    const rows = await owner.query(
      `SELECT id, amount::text AS amount FROM ledger_entries ORDER BY id LIMIT 1`,
    );
    const target = rows[0];
    expect(target).toBeTruthy();

    await expect(
      runMaintenance(
        {
          scope: 'ledger',
          file: 'bad.sql',
          sql: `UPDATE ledger_entries SET amount = 999999999.99 WHERE id = '${target.id}'; SELECT 1/0;`,
          reason: 'e2e rollback',
          operator,
        },
        owner,
      ),
    ).rejects.toThrow();

    const afterRows = await owner.query(
      `SELECT amount::text AS amount FROM ledger_entries WHERE id = $1`,
      [target.id],
    );
    expect(afterRows[0].amount).toBe(target.amount);

    const after = await owner.query(
      `SELECT count(*)::int AS c FROM audit_logs WHERE action = 'ledger_maintenance_used'
       AND metadata->>'operator' = $1`,
      [operator],
    );
    expect(after[0].c).toBe(0);
  });
});
