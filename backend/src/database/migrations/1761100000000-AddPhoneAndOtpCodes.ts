import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * F11: users.phone (E.164 không dấu) + bảng otp_codes. phone unique partial
 * (staff không có SĐT, nhiều NULL hợp lệ). otp_codes cần UPDATE (attempts,
 * consumed_at) nên GRANT có UPDATE, không cấp DELETE — dòng cũ vô hại vì mọi
 * truy vấn lọc theo expires_at/consumed_at.
 */
export class AddPhoneAndOtpCodes1761100000000 implements MigrationInterface {
  name = 'AddPhoneAndOtpCodes1761100000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE users ADD COLUMN phone varchar(15)`);
    await q.query(`ALTER TABLE users ALTER COLUMN email DROP NOT NULL`);
    await q.query(
      `CREATE UNIQUE INDEX users_phone_key ON users (phone) WHERE phone IS NOT NULL`,
    );
    await q.query(`
      CREATE TABLE otp_codes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        phone varchar(15) NOT NULL,
        code_hash varchar(255) NOT NULL,
        purpose varchar(20) NOT NULL DEFAULT 'register',
        attempts smallint NOT NULL DEFAULT 0,
        consumed_at timestamptz,
        expires_at timestamptz NOT NULL,
        request_ip inet,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);
    await q.query(
      `CREATE INDEX idx_otp_codes_phone_created ON otp_codes (phone, created_at DESC)`,
    );
    await q.query(`REVOKE ALL ON otp_codes FROM PUBLIC`);
    await q.query(`GRANT SELECT, INSERT, UPDATE ON otp_codes TO banking_app`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`REVOKE ALL ON otp_codes FROM banking_app`);
    await q.query(`DROP TABLE otp_codes`);
    await q.query(`DROP INDEX users_phone_key`);
    await q.query(`ALTER TABLE users ALTER COLUMN email SET NOT NULL`);
    await q.query(`ALTER TABLE users DROP COLUMN phone`);
  }
}
