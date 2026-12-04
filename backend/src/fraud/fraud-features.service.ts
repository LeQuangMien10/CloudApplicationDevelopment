import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

/**
 * Tên và thứ tự đặc trưng gửi cho dịch vụ chấm điểm, theo docs/phase2/ai.md mục 4.
 * Đổi danh sách này thì phải tăng phiên bản model.
 */
export const FRAUD_FEATURE_NAMES = [
  'log_amount',
  'amount_to_avg30',
  'tx_count_5m',
  'tx_count_1h',
  'tx_count_24h',
  'is_new_payee',
  'hour_sin',
  'hour_cos',
  'drain_ratio',
  'recipient_fan_in_24h',
  'sender_fan_in_24h',
  'account_age_days',
] as const;

export type FraudFeatureName = (typeof FRAUD_FEATURE_NAMES)[number];
export type FraudFeatures = Record<FraudFeatureName, number>;

/** Đặc trưng của một giao dịch, kèm giá trị phụ mà luật cần nhưng không gửi cho model. */
export interface FraudFeatureSet {
  transactionId: string;
  /** Số tiền dạng numeric(18,2), để luật so với ngưỡng tiền mà không qua number */
  amount: string;
  /** Số giao dịch completed trong 30 ngày trước, cho điều kiện K của LARGE_AMOUNT */
  completedCount30d: number;
  features: FraudFeatures;
}

/**
 * Phụ trách: TV3 Nhật. Tính đặc trưng của một giao dịch chuyển khoản bằng một câu SQL (F6).
 *
 * Định nghĩa chính xác ở docs/phase2/ai.md mục 4, Python tính offline phải ra cùng kết quả:
 * - t là created_at của giao dịch đang chấm. Mọi khung thời gian là [t − khung, t): tính mốc
 *   t − khung, không tính t, nên không tính chính giao dịch này và các giao dịch sau nó.
 * - Chỉ tính type = 'transfer'. tx_count_* đếm cả completed và failed, các đặc trưng khác chỉ
 *   tính completed.
 * - 30 ngày tính là đúng 720 giờ, như timedelta(days=30) của Python.
 * - Giờ lấy theo Asia/Ho_Chi_Minh. So sánh thời gian làm trong SQL, không qua Date của JS
 *   (Date chỉ giữ mili giây, created_at lưu micro giây).
 */
@Injectable()
export class FraudFeaturesService {
  /** Trả null khi không tìm thấy giao dịch, hoặc giao dịch không phải chuyển khoản completed. */
  async compute(
    manager: EntityManager,
    transactionId: string,
  ): Promise<FraudFeatureSet | null> {
    const [row] = (await manager.query(
      `
      WITH tx AS (
        SELECT t.id, t.from_account_id, t.to_account_id, t.amount, t.created_at,
               a.created_at AS account_created_at
        FROM transactions t
        JOIN accounts a ON a.id = t.from_account_id
        WHERE t.id = $1 AND t.type = 'transfer' AND t.status = 'completed'
      )
      SELECT
        tx.id AS "transactionId",
        tx.amount::text AS "amount",
        hist.cnt AS "completedCount30d",
        ln(1 + tx.amount)::float8 AS "log_amount",
        CASE WHEN hist.cnt = 0 THEN 1 ELSE (tx.amount / hist.avg_amount)::float8 END
          AS "amount_to_avg30",
        vel.c5m AS "tx_count_5m",
        vel.c1h AS "tx_count_1h",
        vel.c24h AS "tx_count_24h",
        CASE WHEN EXISTS (
          SELECT 1 FROM transactions p
          WHERE p.from_account_id = tx.from_account_id
            AND p.to_account_id = tx.to_account_id
            AND p.type = 'transfer' AND p.status = 'completed'
            AND p.created_at < tx.created_at
        ) THEN 0 ELSE 1 END AS "is_new_payee",
        sin(2 * pi() * hr.h / 24) AS "hour_sin",
        cos(2 * pi() * hr.h / 24) AS "hour_cos",
        -- Số dư trước giao dịch dựng lại từ dòng debit của chính giao dịch này
        (tx.amount / (debit.balance_after + tx.amount))::float8 AS "drain_ratio",
        (
          SELECT count(DISTINCT p.from_account_id)::int FROM transactions p
          WHERE p.to_account_id = tx.to_account_id
            AND p.type = 'transfer' AND p.status = 'completed'
            AND p.created_at >= tx.created_at - interval '24 hours'
            AND p.created_at < tx.created_at
        ) AS "recipient_fan_in_24h",
        (
          SELECT count(DISTINCT p.from_account_id)::int FROM transactions p
          WHERE p.to_account_id = tx.from_account_id
            AND p.type = 'transfer' AND p.status = 'completed'
            AND p.created_at >= tx.created_at - interval '24 hours'
            AND p.created_at < tx.created_at
        ) AS "sender_fan_in_24h",
        (extract(epoch FROM tx.created_at - tx.account_created_at) / 86400)::float8
          AS "account_age_days"
      FROM tx
      JOIN ledger_entries debit
        ON debit.transaction_id = tx.id AND debit.direction = 'debit'
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS cnt, avg(p.amount) AS avg_amount
        FROM transactions p
        WHERE p.from_account_id = tx.from_account_id
          AND p.type = 'transfer' AND p.status = 'completed'
          -- 720 giờ, không viết '30 days': cộng trừ theo ngày phụ thuộc múi giờ của phiên
          AND p.created_at >= tx.created_at - interval '720 hours'
          AND p.created_at < tx.created_at
      ) hist
      CROSS JOIN LATERAL (
        SELECT
          count(*) FILTER (WHERE p.created_at >= tx.created_at - interval '5 minutes')::int AS c5m,
          count(*) FILTER (WHERE p.created_at >= tx.created_at - interval '1 hour')::int AS c1h,
          count(*)::int AS c24h
        FROM transactions p
        WHERE p.from_account_id = tx.from_account_id
          AND p.type = 'transfer' AND p.status IN ('completed', 'failed')
          AND p.created_at >= tx.created_at - interval '24 hours'
          AND p.created_at < tx.created_at
      ) vel
      CROSS JOIN LATERAL (
        SELECT extract(hour FROM tx.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::int AS h
      ) hr
      `,
      [transactionId],
    )) as (Omit<FraudFeatureSet, 'features'> & FraudFeatures)[];
    if (!row) return null;

    const features = Object.fromEntries(
      FRAUD_FEATURE_NAMES.map((name) => [name, row[name]]),
    ) as FraudFeatures;
    return {
      transactionId: row.transactionId,
      amount: row.amount,
      completedCount30d: row.completedCount30d,
      features,
    };
  }
}
