import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { Relation } from 'typeorm';
import type { Account } from '../../accounts/entities/account.entity.js';

export enum UserRole {
  CUSTOMER = 'customer',
  OPERATOR = 'operator',
  AUDITOR = 'auditor',
  ADMIN = 'admin',
}

export enum UserStatus {
  ACTIVE = 'active',
  LOCKED = 'locked',
}

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'full_name', type: 'varchar', length: 100 })
  fullName: string;

  /** Luôn lưu dạng chữ thường. F11: khách có thể không có email (đăng ký bằng SĐT). */
  @Column({ type: 'varchar', length: 255, unique: true, nullable: true })
  email: string | null;

  /** SĐT E.164 không dấu (84901234567), chỉ khách hàng có; staff để null. */
  @Column({ type: 'varchar', length: 15, nullable: true })
  @Index('users_phone_key', { unique: true, where: 'phone IS NOT NULL' })
  phone: string | null;

  /** bcrypt hash. Không bao giờ trả trường này ra API. */
  @Column({
    name: 'password_hash',
    type: 'varchar',
    length: 255,
    select: false,
  })
  passwordHash: string;

  @Column({
    type: 'enum',
    enum: UserRole,
    enumName: 'user_role',
    default: UserRole.CUSTOMER,
  })
  role: UserRole;

  @Column({
    type: 'enum',
    enum: UserStatus,
    enumName: 'user_status',
    default: UserStatus.ACTIVE,
  })
  status: UserStatus;

  @OneToMany('Account', 'user')
  accounts: Relation<Account[]>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
