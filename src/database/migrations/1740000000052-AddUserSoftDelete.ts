import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddUserSoftDelete1740000000052 implements MigrationInterface {
  name = 'AddUserSoftDelete1740000000052';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE users ADD COLUMN deleted_at timestamptz NULL, ADD COLUMN deleted_by uuid NULL`,
    );
    // Email của người dùng đã xóa được giải phóng để tạo lại tài khoản.
    await queryRunner.query(`DROP INDEX uq_users_email_ci`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX uq_users_email_ci ON users (lower(btrim(email))) WHERE deleted_at IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM users WHERE deleted_at IS NOT NULL) THEN
          RAISE EXCEPTION 'Cannot revert: soft-deleted users exist';
        END IF;
      END $$`,
    );
    await queryRunner.query(`DROP INDEX uq_users_email_ci`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX uq_users_email_ci ON users (lower(btrim(email)))`,
    );
    await queryRunner.query(
      `ALTER TABLE users DROP COLUMN deleted_by, DROP COLUMN deleted_at`,
    );
  }
}
