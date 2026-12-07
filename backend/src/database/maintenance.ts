import { readFileSync } from 'fs';
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditAction, AuditLog } from '../audit/entities/audit-log.entity.js';
import { buildDataSourceOptions } from './typeorm.config.js';

export type MaintenanceScope = 'ledger' | 'audit';

export interface MaintenanceOptions {
  scope: MaintenanceScope;
  /** Đường dẫn file SQL chứa các lệnh bảo trì. */
  file: string;
  /** Lý do bảo trì — ghi vào metadata audit. */
  reason: string;
  /** Ai chạy bảo trì (tên người dùng thật) — ghi vào metadata audit. */
  operator: string;
  /** Nội dung SQL của file (CLI đọc từ file rồi truyền vào). */
  sql: string;
}

export interface MaintenanceResult {
  ok: true;
}

const SET_CONFIG: Record<MaintenanceScope, string> = {
  ledger: `SELECT set_config('app.ledger_maintenance', 'on', true)`,
  audit: `SELECT set_config('app.audit_maintenance', 'on', true)`,
};

const ACTION: Record<MaintenanceScope, AuditAction> = {
  ledger: AuditAction.LEDGER_MAINTENANCE_USED,
  audit: AuditAction.AUDIT_MAINTENANCE_USED,
};

/**
 * Chạy một đợt bảo trì sổ cái / audit log (F-threat-model risk 4): trong MỘT
 * transaction — bật chế độ bảo trì (set_config, sống tới hết transaction),
 * chạy SQL từ file, rồi ghi 1 dòng audit về đợt bảo trì. Mọi thứ commit cùng
 * nhau: SQL lỗi thì rollback cả log — và log commit thì bắt buộc phải có SQL
 * chạy trước đó. Không có cửa sổ sửa dữ liệu mà không để lại vết.
 *
 * Chạy bằng user owner (thành viên ledger_maintainer / audit_maintainer):
 *   npm run db:maintenance -- --scope ledger --file ops.sql \
 *     --reason "Dọn dữ liệu test" --operator "Châu Anh"
 */
export async function runMaintenance(
  options: MaintenanceOptions,
  ds: DataSource,
): Promise<MaintenanceResult> {
  if (options.scope !== 'ledger' && options.scope !== 'audit') {
    throw new Error(
      `scope phải là 'ledger' hoặc 'audit' (nhận: ${String(options.scope)})`,
    );
  }

  // Chặn transaction control trong file: COMMIT/ROLLBACK giữa file sẽ commit
  // hoặc hủy phần trước mà không có vết audit — phá bảo chứng "một transaction,
  // log và SQL commit cùng nhau". Toàn bộ file phải nằm trong transaction của
  // script; commit cuối do script tự thực hiện.
  if (/\b(?:commit|rollback)\b/i.test(options.sql)) {
    throw new Error(
      'File bảo trì không được chứa COMMIT/ROLLBACK — toàn bộ SQL phải commit cùng vết audit trong transaction của script',
    );
  }

  await ds.transaction(async (manager) => {
    await manager.query(SET_CONFIG[options.scope]);
    await manager.query(options.sql);

    await manager.insert(AuditLog, {
      actorId: null,
      actorRole: null,
      action: ACTION[options.scope],
      targetType: null,
      targetId: null,
      requestId: `maintenance-${Date.now()}`.slice(0, 64),
      ip: null,
      metadata: {
        scope: options.scope,
        operator: options.operator,
        reason: options.reason,
        file: options.file,
      },
    });
  });
  return { ok: true };
}

/** CLI entry: npx db:maintenance -- --scope ledger --file ops.sql --reason ... --operator ... */
async function main() {
  const args = process.argv.slice(2);
  const read = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };

  const options: MaintenanceOptions = {
    scope: read('--scope') as MaintenanceScope,
    file: read('--file') ?? '',
    reason: read('--reason') ?? '',
    operator: read('--operator') ?? '',
    sql: '',
  };

  if (
    (options.scope !== 'ledger' && options.scope !== 'audit') ||
    !options.file ||
    !options.reason ||
    !options.operator
  ) {
    Logger.error(
      'Thiếu tham số. Cần: --scope ledger|audit --file <file.sql> --reason "..." --operator "..."',
      'Maintenance',
    );
    process.exitCode = 1;
    return;
  }

  options.sql = readFileSync(options.file, 'utf8');

  const ds = await new DataSource(
    buildDataSourceOptions(process.env, 'owner'),
  ).initialize();
  try {
    await runMaintenance(options, ds);
    Logger.log(
      `Bảo trì ${options.scope} xong, đã ghi vết audit (operator: ${options.operator})`,
      'Maintenance',
    );
  } catch (err) {
    Logger.error(
      `Bảo trì thất bại, đã rollback (không ghi vết): ${
        err instanceof Error ? err.message : String(err)
      }`,
      'Maintenance',
    );
    process.exitCode = 1;
  } finally {
    await ds.destroy();
  }
}

// Chạy trực tiếp bằng node, không chạy khi import để test
if (process.argv[1]?.endsWith('maintenance.js')) {
  await main();
}
