import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/** Một mã OTP đã cấp (F11). banking_app có SELECT, INSERT, UPDATE (tăng
 * attempts, đánh dấu consumed_at) nhưng không có DELETE — dòng cũ vô hại vì
 * mọi truy vấn lọc theo expires_at/consumed_at. */
@Entity('otp_codes')
@Index('idx_otp_codes_phone_created', ['phone', 'createdAt'])
export class OtpCode {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** SĐT E.164 không dấu đã chuẩn hóa. */
  @Column({ type: 'varchar', length: 15 })
  phone: string;

  /** bcrypt hash của mã 6 số. Không bao giờ trả trường này ra API. */
  @Column({ name: 'code_hash', type: 'varchar', length: 255 })
  codeHash: string;

  /** Mục đích cấp mã; hiện chỉ có 'register'. */
  @Column({ type: 'varchar', length: 20, default: 'register' })
  purpose: string;

  /** Số lần nhập sai của mã này; chạm 5 thì mã hết hiệu lực. */
  @Column({ type: 'smallint', default: 0 })
  attempts: number;

  /** Thời điểm mã được dùng thành công; null = chưa dùng. */
  @Column({ name: 'consumed_at', type: 'timestamptz', nullable: true })
  consumedAt: Date | null;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @Column({ name: 'request_ip', type: 'inet', nullable: true })
  requestIp: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
