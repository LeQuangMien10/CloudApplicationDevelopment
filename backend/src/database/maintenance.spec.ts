import { AuditAction } from '../audit/entities/audit-log.entity.js';
import { AuditLog } from '../audit/entities/audit-log.entity.js';
import { DataSource } from 'typeorm';
import { runMaintenance } from './maintenance.js';

describe('runMaintenance — bảo trì có vết audit', () => {
  const manager = {
    query: vi.fn(async () => []),
    insert: vi.fn(async () => ({})),
  };
  const ds = {
    transaction: vi.fn(async (cb: (m: unknown) => unknown) =>
      cb(manager),
    ),
  } as unknown as DataSource;

  const options = {
    scope: 'ledger' as const,
    file: 'ops.sql',
    sql: 'UPDATE ledger_entries SET amount = amount;',
    reason: 'Sửa dữ liệu test',
    operator: 'Châu Anh',
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('bật chế độ bảo trì trong transaction, chạy SQL file, ghi audit cùng transaction', async () => {
    const res = await runMaintenance(options, ds);

    expect(res).toEqual({ ok: true });
    // bật đúng chế độ theo scope, sống trong transaction (set_config true = tính tới hết transaction)
    expect(manager.query).toHaveBeenCalledWith(
      `SELECT set_config('app.ledger_maintenance', 'on', true)`,
    );
    // chạy SQL của file bảo trì
    expect(manager.query).toHaveBeenCalledWith(options.sql);
    // audit ghi cùng transaction với thao tác — rollback thì log cũng rollback
    expect(manager.insert).toHaveBeenCalledWith(
      AuditLog,
      expect.objectContaining({
        actorId: null,
        actorRole: null,
        action: AuditAction.LEDGER_MAINTENANCE_USED,
        requestId: expect.stringContaining('maintenance-'),
        metadata: {
          scope: 'ledger',
          operator: 'Châu Anh',
          reason: 'Sửa dữ liệu test',
          file: 'ops.sql',
        },
      }),
    );
  });

  it('scope audit thì bật app.audit_maintenance và ghi action audit_maintenance_used', async () => {
    await runMaintenance(
      { ...options, scope: 'audit', sql: 'DELETE FROM audit_logs WHERE created_at < now();' },
      ds,
    );

    expect(manager.query).toHaveBeenCalledWith(
      `SELECT set_config('app.audit_maintenance', 'on', true)`,
    );
    expect(manager.insert).toHaveBeenCalledWith(
      AuditLog,
      expect.objectContaining({
        action: AuditAction.AUDIT_MAINTENANCE_USED,
      }),
    );
  });

  it.each(['COMMIT;', 'commit;', 'ROLLBACK TO SAVEPOINT x;', '  commit  '])(
    'file SQL chứa %s -> ném lỗi trước khi mở transaction (COMMIT giữa file sẽ commit phần trước mà không có vết audit)',
    async (sql) => {
      await expect(runMaintenance({ ...options, sql }, ds)).rejects.toThrow(
        /COMMIT|ROLLBACK/,
      );
      expect(ds.transaction).not.toHaveBeenCalled();
      expect(manager.insert).not.toHaveBeenCalled();
    },
  );

  it('SQL bảo trì lỗi -> transaction rollback, KHÔNG ghi audit (không có cửa sổ sửa mà không log)', async () => {
    manager.query.mockImplementation(async (sql: string) => {
      if (sql === options.sql) throw new Error('permission denied');
      return [];
    });

    await expect(runMaintenance(options, ds)).rejects.toThrow(
      'permission denied',
    );

    expect(manager.insert).not.toHaveBeenCalled();
  });

  it('scope lạ -> ném lỗi trước khi mở transaction', async () => {
    const bad = { ...options, scope: 'khac' as never };

    await expect(runMaintenance(bad, ds)).rejects.toThrow(/scope/);
    expect(ds.transaction).not.toHaveBeenCalled();
  });
});
