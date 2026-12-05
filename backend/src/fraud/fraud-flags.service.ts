import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { ListFraudFlagsQuery } from './dto/list-fraud-flags.query.js';
import type {
  FraudFlagPageResponse,
  FraudFlagResponse,
} from './dto/fraud-flag.response.js';
import type {
  FraudFlagStatus,
  FraudRuleCode,
} from './entities/fraud-flag.entity.js';

/** Một dòng của câu SELECT cảnh báo, trước khi gom thành FraudFlagResponse. */
interface FraudFlagRow {
  id: string;
  ruleCode: FraudRuleCode;
  score: number;
  status: FraudFlagStatus;
  createdAt: Date;
  reviewedAt: Date | null;
  note: string | null;
  transactionId: string;
  amount: string;
  transactionCreatedAt: Date;
  fromAccountId: string;
  fromAccountNumber: string;
  toAccountId: string;
  toAccountNumber: string;
  reviewerId: string | null;
  reviewerName: string | null;
}

/**
 * Cột lấy ra cho mỗi cảnh báo. Chỉ đúng các trường trả cho client, không có số dư, email,
 * tên chủ tài khoản. Dùng chung cho danh sách và cho cảnh báo vừa xử lý.
 */
const FLAG_COLUMNS = `
  f.id, f.rule_code AS "ruleCode", f.score, f.status, f.created_at AS "createdAt",
  f.reviewed_at AS "reviewedAt", f.note,
  t.id AS "transactionId", t.amount::text AS "amount", t.created_at AS "transactionCreatedAt",
  fa.id AS "fromAccountId", fa.account_number AS "fromAccountNumber",
  ta.id AS "toAccountId", ta.account_number AS "toAccountNumber",
  r.id AS "reviewerId", r.full_name AS "reviewerName"`;

const FLAG_JOINS = `
  FROM fraud_flags f
  JOIN transactions t ON t.id = f.transaction_id
  JOIN accounts fa ON fa.id = t.from_account_id
  JOIN accounts ta ON ta.id = t.to_account_id
  LEFT JOIN users r ON r.id = f.reviewed_by`;

/** Phụ trách: TV3 Nhật. Cảnh báo bất thường cho operator, auditor, admin (F6). */
@Injectable()
export class FraudFlagsService {
  constructor(private readonly dataSource: DataSource) {}

  /** Danh sách mới nhất trước, lọc theo trạng thái nếu có. */
  async findPaginated(
    query: ListFraudFlagsQuery,
  ): Promise<FraudFlagPageResponse> {
    const filter = query.status ? 'WHERE f.status = $1' : '';
    const filterParams = query.status ? [query.status] : [];

    const [{ total }] = (await this.dataSource.query(
      `SELECT count(*)::int AS total FROM fraud_flags f ${filter}`,
      filterParams,
    )) as { total: number }[];
    const rows = (await this.dataSource.query(
      `SELECT ${FLAG_COLUMNS} ${FLAG_JOINS} ${filter}
       ORDER BY f.created_at DESC, f.id DESC
       LIMIT $${filterParams.length + 1} OFFSET $${filterParams.length + 2}`,
      [...filterParams, query.limit, (query.page - 1) * query.limit],
    )) as FraudFlagRow[];

    return {
      items: rows.map(toFraudFlagResponse),
      total,
      page: query.page,
      limit: query.limit,
    };
  }
}

function toFraudFlagResponse(row: FraudFlagRow): FraudFlagResponse {
  return {
    id: row.id,
    ruleCode: row.ruleCode,
    score: row.score,
    status: row.status,
    createdAt: row.createdAt,
    transaction: {
      id: row.transactionId,
      amount: row.amount,
      createdAt: row.transactionCreatedAt,
      from: { id: row.fromAccountId, accountNumber: row.fromAccountNumber },
      to: { id: row.toAccountId, accountNumber: row.toAccountNumber },
    },
    reviewedBy:
      row.reviewerId && row.reviewerName
        ? { id: row.reviewerId, fullName: row.reviewerName }
        : null,
    reviewedAt: row.reviewedAt,
    note: row.note,
  };
}
