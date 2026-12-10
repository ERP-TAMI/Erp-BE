import {
  Entity,
  Column,
  DeleteDateColumn,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { RecordStatus } from '../../../common/enums/database.enums';
import { PurchaseOrderMode } from '../../../common/enums/purchase-order-mode.enum';

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 255 })
  email: string;

  @Column({ type: 'varchar', length: 255, name: 'password_hash' })
  passwordHash: string;

  @Column({ type: 'varchar', length: 200, name: 'full_name' })
  fullName: string;

  @Column({ type: 'varchar', length: 20, nullable: true })
  phone: string | null;

  @Column({ type: 'varchar', length: 500, nullable: true, name: 'avatar_url' })
  avatarUrl: string | null;

  @Column({ type: 'enum', enum: RecordStatus, enumName: 'record_status' })
  status: RecordStatus;

  @Column({ type: 'boolean', default: true, name: 'must_change_password' })
  mustChangePassword: boolean;

  @Column({ type: 'int', default: 0, name: 'login_failed_count' })
  loginFailedCount: number;

  @Column({ type: 'timestamptz', nullable: true, name: 'lockout_until' })
  lockoutUntil: Date | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'manually_locked_at' })
  manuallyLockedAt: Date | null;

  @Column({ type: 'uuid', nullable: true, name: 'manually_locked_by' })
  manuallyLockedBy: string | null;

  @Column({ type: 'int', default: 1, name: 'auth_version' })
  authVersion: number;

  @Column({
    type: 'varchar',
    length: 20,
    default: PurchaseOrderMode.FULL_ACCESS,
    name: 'purchase_order_mode',
  })
  purchaseOrderMode: PurchaseOrderMode;

  @Column({ type: 'timestamptz', nullable: true, name: 'last_login_at' })
  lastLoginAt: Date | null;

  @Column({ type: 'bigint', default: 1, name: 'row_version' })
  rowVersion: number;

  @Column({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date;

  @Column({ type: 'timestamptz', name: 'updated_at' })
  updatedAt: Date;

  // Xóa mềm: repository/QueryBuilder của TypeORM tự bỏ qua dòng đã xóa.
  @DeleteDateColumn({ type: 'timestamptz', name: 'deleted_at' })
  deletedAt: Date | null;

  @Column({ type: 'uuid', nullable: true, name: 'deleted_by' })
  deletedBy: string | null;
}
