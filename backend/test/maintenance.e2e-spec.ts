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
    });
  });

  it('SQL lỗi -> rollback toàn bộ, không để lại vết audit cho đợt bảo trì thất bại', async () => {
    const operator = `e2e-maint-fail-${Date.now()}`;
    const before = await owner.query(
      `SELECT count(*)::int AS c FROM audit_logs WHERE action = 'ledger_maintenance_used'
       AND metadata->>'operator' = $1`,
      [operator],
    );

    await expect(
      runMaintenance(
        {
          scope: 'ledger',
          file: 'bad.sql',
          sql: 'UPDATE ledger_entries SET amount = amount; SELECT 1/0;',
          reason: 'e2e rollback',
          operator,
        },
        owner,
      ),
    ).rejects.toThrow();

    const after = await owner.query(
      `SELECT count(*)::int AS c FROM audit_logs WHERE action = 'ledger_maintenance_used'
       AND metadata->>'operator' = $1`,
      [operator],
    );
    expect(after[0].c).toBe(before[0].c);
  });
});
