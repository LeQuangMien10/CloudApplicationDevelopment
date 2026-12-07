import { createHash } from 'crypto';
import { AuditAction } from '../audit/entities/audit-log.entity.js';
import { AuditLog } from '../audit/entities/audit-log.entity.js';
import { DataSource } from 'typeorm';
import { parseMaintenanceArgs, runMaintenance } from './maintenance.js';

describe('parseMaintenanceArgs — tham số CLI', () => {
  const argv = [
    '--scope',
    'ledger',
    '--file',
    'ops.sql',
    '--reason',
    'dọn dữ liệu test',
    '--operator',
    'Châu Anh',
  ];

  it('đọc đủ 4 tham số', () => {
    expect(parseMaintenanceArgs(argv)).toEqual({
      scope: 'ledger',
      file: 'ops.sql',
      reason: 'dọn dữ liệu test',
      operator: 'Châu Anh',
      sql: '',
    });
  });

  it('thiếu tham số -> lỗi kèm cú pháp đúng', () => {
    expect(() => parseMaintenanceArgs(['--scope', 'ledger'])).toThrow(
      /Thiếu tham số/,
    );
  });

  it('scope lạ -> lỗi', () => {
    expect(() =>
      parseMaintenanceArgs([
        '--scope',
        'khac',
        '--file',
        'a.sql',
        '--reason',
        'r',
        '--operator',
        'o',
      ]),
    ).toThrow(/scope/);
  });

  it('giá trị bắt đầu bằng -- (thiếu giá trị sau một flag) -> lỗi, không âm thầm biến flag thành giá trị', () => {
    // `--reason --operator X` trước đây biến reason thành chuỗi "--operator"
    expect(() =>
      parseMaintenanceArgs([
        '--scope',
        'audit',
        '--file',
        'a.sql',
        '--reason',
        '--operator',
        'X',
      ]),
    ).toThrow(/bắt đầu bằng --/);
  });
});

describe('runMaintenance — bảo trì có vết audit', () => {
  const query = vi.fn(async () => [] as unknown[]);
  const insert = vi.fn(async () => ({}));
  const transaction = vi.fn(async (cb: (m: unknown) => unknown) =>
    cb({ query, insert }),
  );
  const manager = { query, insert };
  const ds = { transaction } as unknown as DataSource;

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
          // vết audit phải nói được đã chạy SQL gì kể cả khi file bị sửa sau
          fileSha256: createHash('sha256').update(options.sql).digest('hex'),
        },
      }),
    );
  });

  it('scope audit thì bật app.audit_maintenance và ghi action audit_maintenance_used', async () => {
    await runMaintenance(
      {
        ...options,
        scope: 'audit',
        sql: 'DELETE FROM audit_logs WHERE created_at < now();',
      },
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

  it.each([
    'COMMIT;',
    'commit;',
    'ROLLBACK TO SAVEPOINT x;',
    '  commit  ',
    // PostgreSQL: END = COMMIT, ABORT = ROLLBACK (từ khóa cũ nhưng vẫn hợp lệ)
    'UPDATE t SET x = 1; END;',
    'ABORT;',
    'END WORK;',
    'BEGIN WORK;',
    'START TRANSACTION ISOLATION LEVEL SERIALIZABLE;',
    'PREPARE TRANSACTION "giao_dich_later";',
    'SAVEPOINT s;',
    'RELEASE SAVEPOINT s;',
  ])(
    'file SQL chứa lệnh điều khiển transaction %s -> chặn trước khi mở transaction (commit phần trước mà không có vết audit)',
    async (sql) => {
      await expect(runMaintenance({ ...options, sql }, ds)).rejects.toThrow(
        /điều khiển transaction/,
      );
      expect(transaction).not.toHaveBeenCalled();
      expect(manager.insert).not.toHaveBeenCalled();
    },
  );

  it('CASE ... END là biểu thức trong câu lệnh, không phải COMMIT -> không chặn nhầm', async () => {
    const sql =
      "SELECT CASE WHEN amount > 0 THEN 'du' ELSE 'am' END FROM ledger_entries;";

    await expect(runMaintenance({ ...options, sql }, ds)).resolves.toEqual({
      ok: true,
    });
    expect(transaction).toHaveBeenCalled();
  });

  it('từ khóa transaction trong comment (-- và /* */) không bị chặn nhầm', async () => {
    const sql = [
      'UPDATE ledger_entries SET note = note WHERE id = 1;',
      '-- COMMIT tạm khi cần xem kết quả',
      '/* ROLLBACK về trước nếu sai */',
      'SELECT 1;',
    ].join('\n');

    await expect(runMaintenance({ ...options, sql }, ds)).resolves.toEqual({
      ok: true,
    });
  });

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
    expect(transaction).not.toHaveBeenCalled();
  });
});
