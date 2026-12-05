import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * F6 Phase 2: bảng fraud_flags, cảnh báo giao dịch bất thường do worker ghi (docs/phase2/ai.md mục 5).
 *
 * - Mỗi luật trúng là một dòng. UNIQUE (transaction_id, rule_code) để worker xử lý lại sự kiện
 *   bằng INSERT ... ON CONFLICT DO NOTHING mà không tạo cảnh báo trùng.
 * - rule_code có sẵn ML_ANOMALY (dịch vụ chấm điểm, làm sau) để lúc đó không phải sửa ràng buộc.
 * - score theo thang 0 đến 100 cho mọi rule_code.
 * - Trạng thái và người xử lý phải khớp nhau: open thì chưa có người xử lý, confirmed hoặc
 *   dismissed thì bắt buộc có reviewed_by, reviewed_at.
 * - banking_app có SELECT, INSERT, và UPDATE chỉ trên các cột xử lý cảnh báo: lộ credential của
 *   app cũng không sửa được luật, điểm hay giao dịch của một cảnh báo. Không có DELETE.
 */
export class CreateFraudFlags1761000000000 implements MigrationInterface {
  name = 'CreateFraudFlags1761000000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE fraud_flags (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        transaction_id uuid NOT NULL REFERENCES transactions(id),
        rule_code varchar(30) NOT NULL,
        score smallint NOT NULL,
        status varchar(20) NOT NULL DEFAULT 'open',
        reviewed_by uuid REFERENCES users(id),
        reviewed_at timestamptz,
        note varchar(500),
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_fraud_flags_transaction_rule UNIQUE (transaction_id, rule_code),
        CONSTRAINT chk_fraud_flags_rule_code CHECK (rule_code IN ('LARGE_AMOUNT', 'HIGH_VELOCITY', 'NEW_PAYEE_LARGE', 'DRAIN_ACCOUNT', 'ML_ANOMALY')),
        CONSTRAINT chk_fraud_flags_status CHECK (status IN ('open', 'confirmed', 'dismissed')),
        CONSTRAINT chk_fraud_flags_score_range CHECK (score BETWEEN 0 AND 100),
        CONSTRAINT chk_fraud_flags_review CHECK ((status = 'open' AND reviewed_by IS NULL AND reviewed_at IS NULL) OR (status <> 'open' AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))
      );
    `);

    // API của operator lọc theo trạng thái, mới nhất trước. Tra theo giao dịch đã có UNIQUE ở trên.
    await q.query(
      `CREATE INDEX idx_fraud_flags_status_created ON fraud_flags (status, created_at)`,
    );

    await q.query(`REVOKE ALL ON fraud_flags FROM PUBLIC`);
    await q.query(`GRANT SELECT, INSERT ON fraud_flags TO banking_app`);
    await q.query(
      `GRANT UPDATE (status, reviewed_by, reviewed_at, note) ON fraud_flags TO banking_app`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`REVOKE ALL ON fraud_flags FROM banking_app`);
    await q.query(`DROP TABLE fraud_flags`);
  }
}
