import { HttpStatus, Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { AuditAction } from '../audit/entities/audit-log.entity.js';
import { AuditService } from '../audit/audit.service.js';
import { AppException } from '../common/exceptions/app.exception.js';
import type { ListFraudFlagsQuery } from './dto/list-fraud-flags.query.js';
import type {
  FraudFlagPageResponse,
  FraudFlagResponse,
} from './dto/fraud-flag.response.js';
import type { ReviewFraudFlagDto } from './dto/review-fraud-flag.dto.js';
import {
  FraudFlagStatus,
  type FraudRuleCode,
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
  constructor(
    private readonly dataSource: DataSource,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Operator xử lý cảnh báo: chỉ từ open sang confirmed hoặc dismissed, một lần duy nhất.
   *
   * - Khóa dòng bằng FOR UPDATE: hai operator xử lý cùng lúc thì người sau chờ, rồi thấy
   *   cảnh báo đã xử lý và nhận 409, không ghi đè quyết định của người trước.
   * - UPDATE chỉ 4 cột: banking_app chỉ có quyền UPDATE trên status, reviewed_by, reviewed_at,
   *   note (migration CreateFraudFlags), nên không dùng save() của TypeORM.
   * - Audit log ghi trong cùng transaction.
   */
  async review(
    id: string,
    dto: ReviewFraudFlagDto,
    actor: { id: string; role: string },
  ): Promise<FraudFlagResponse> {
    return this.dataSource.transaction(async (manager) => {
      const [flag] = (await manager.query(
        `SELECT transaction_id AS "transactionId", rule_code AS "ruleCode", status
         FROM fraud_flags WHERE id = $1 FOR UPDATE`,
        [id],
      )) as {
        transactionId: string;
        ruleCode: FraudRuleCode;
        status: FraudFlagStatus;
      }[];
      if (!flag) {
        throw new AppException(
          'FRAUD_FLAG_NOT_FOUND',
          'Không tìm thấy cảnh báo',
          HttpStatus.NOT_FOUND,
        );
      }
      if (flag.status !== FraudFlagStatus.OPEN) {
        throw new AppException(
          'FRAUD_FLAG_ALREADY_REVIEWED',
          'Cảnh báo đã được xử lý',
          HttpStatus.CONFLICT,
          { status: flag.status },
        );
      }

      const note = dto.note ?? null;
      await manager.query(
        `UPDATE fraud_flags
         SET status = $2, reviewed_by = $3, reviewed_at = now(), note = $4
         WHERE id = $1`,
        [id, dto.status, actor.id, note],
      );
      await this.auditService.log(manager, {
        actorId: actor.id,
        actorRole: actor.role,
        action: AuditAction.FRAUD_FLAG_REVIEWED,
        targetType: 'fraud_flag',
        targetId: id,
        metadata: {
          transactionId: flag.transactionId,
          ruleCode: flag.ruleCode,
          status: dto.status,
          note,
        },
      });

      return (await this.findOne(manager, id))!;
    });
  }

  private async findOne(
    manager: EntityManager,
    id: string,
  ): Promise<FraudFlagResponse | null> {
    const [row] = (await manager.query(
      `SELECT ${FLAG_COLUMNS} ${FLAG_JOINS} WHERE f.id = $1`,
      [id],
    )) as FraudFlagRow[];
    return row ? toFraudFlagResponse(row) : null;
  }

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
