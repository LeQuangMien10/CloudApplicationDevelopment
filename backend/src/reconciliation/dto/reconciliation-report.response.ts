import { ApiProperty } from '@nestjs/swagger';
import {
  type ReconciliationDetails,
  type ReconciliationReport,
  ReconciliationStatus,
  ReconciliationTrigger,
} from '../entities/reconciliation-report.entity.js';

/**
 * Báo cáo đối soát trả cho client. Chọn từng field thay vì trả entity, để field hay quan hệ
 * thêm vào entity sau này (ví dụ triggeredByUser khi có join) không lọt ra API.
 * Dạng response xem docs/api.md.
 */
export class ReconciliationReportResponse {
  @ApiProperty() id: string;
  @ApiProperty({ enum: ReconciliationTrigger }) trigger: ReconciliationTrigger;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Admin chạy tay, null khi chạy định kỳ',
  })
  triggeredBy: string | null;
  @ApiProperty({ enum: ReconciliationStatus }) status: ReconciliationStatus;
  @ApiProperty() accountsChecked: number;
  @ApiProperty() mismatchedAccounts: number;
  @ApiProperty({ example: '0.00', description: 'Đúng thì bằng "0.00"' })
  totalBalance: string;
  @ApiProperty() transactionsChecked: number;
  @ApiProperty() invalidTransactions: number;
  @ApiProperty({
    type: Object,
    description: 'accountMismatches, transactionMismatches, truncated',
  })
  details: ReconciliationDetails;
  @ApiProperty() durationMs: number;
  @ApiProperty({ description: 'Thời điểm snapshot dữ liệu được đối soát' })
  runAt: Date;
}

export function toReconciliationReportResponse(
  report: ReconciliationReport,
): ReconciliationReportResponse {
  return {
    id: report.id,
    trigger: report.trigger,
    triggeredBy: report.triggeredBy,
    status: report.status,
    accountsChecked: report.accountsChecked,
    mismatchedAccounts: report.mismatchedAccounts,
    totalBalance: report.totalBalance,
    transactionsChecked: report.transactionsChecked,
    invalidTransactions: report.invalidTransactions,
    details: report.details,
    durationMs: report.durationMs,
    runAt: report.runAt,
  };
}
