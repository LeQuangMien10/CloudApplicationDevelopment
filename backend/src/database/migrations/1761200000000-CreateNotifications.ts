import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * F13: bảng notifications, hộp thông báo tiền vào (ADR 009).
 *
 * - Ghi trong cùng transaction với chuyển khoản hoặc nạp tiền, bằng INSERT ... ON CONFLICT DO
 *   NOTHING. UNIQUE (transaction_id, user_id, type) để ghi lại không tạo thông báo trùng.
 * - data (jsonb) chỉ chứa thông tin của tài khoản người nhận thông báo và tên, số tài khoản
 *   bên kia. Không bao giờ có số dư, email, SĐT của bên kia.
 * - Danh sách lọc theo user, mới nhất trước. Đếm chưa đọc dùng partial index trên read_at.
 * - banking_app có SELECT, INSERT, và UPDATE chỉ trên read_at: lộ credential của app cũng
 *   không sửa được nội dung thông báo. Không có DELETE, dọn dòng cũ làm sau.
 */
export class CreateNotifications1761200000000 implements MigrationInterface {
  name = 'CreateNotifications1761200000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE notifications (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id uuid NOT NULL REFERENCES users(id),
        type varchar(30) NOT NULL,
        transaction_id uuid NOT NULL REFERENCES transactions(id),
        data jsonb NOT NULL,
        read_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_notifications_transaction_user_type UNIQUE (transaction_id, user_id, type),
        CONSTRAINT chk_notifications_type CHECK (type IN ('TRANSFER_RECEIVED', 'DEPOSIT_RECEIVED'))
      );
    `);

    await q.query(
      `CREATE INDEX idx_notifications_user_created ON notifications (user_id, created_at DESC)`,
    );
    await q.query(
      `CREATE INDEX idx_notifications_user_unread ON notifications (user_id) WHERE read_at IS NULL`,
    );

    await q.query(`REVOKE ALL ON notifications FROM PUBLIC`);
    await q.query(`GRANT SELECT, INSERT ON notifications TO banking_app`);
    await q.query(`GRANT UPDATE (read_at) ON notifications TO banking_app`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`REVOKE ALL ON notifications FROM banking_app`);
    await q.query(`DROP TABLE notifications`);
  }
}
