import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateProductionPlanScopingAndHardening1740000000053 implements MigrationInterface {
  name = 'CreateProductionPlanScopingAndHardening1740000000053';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Đảm bảo không còn dòng production_plans nào thiếu workshop_id trước khi đặt NOT NULL
    await queryRunner.query(
      `DELETE FROM production_plans WHERE workshop_id IS NULL`,
    );

    await queryRunner.query(`
      ALTER TABLE production_plans
        ALTER COLUMN workshop_id SET NOT NULL,
        ADD COLUMN IF NOT EXISTS updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS row_version bigint NOT NULL DEFAULT 1
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS ix_plan_product_id
        ON production_plans (product_id)
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS ix_plan_workshop_period
        ON production_plans (workshop_id, plan_year, plan_month)
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS user_workshops (
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        workshop_id uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
        assigned_by uuid REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, workshop_id)
      )
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS ix_user_workshops_workshop
        ON user_workshops (workshop_id)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS ix_user_workshops_workshop`);
    await queryRunner.query(`DROP TABLE IF EXISTS user_workshops`);
    await queryRunner.query(`DROP INDEX IF EXISTS ix_plan_workshop_period`);
    await queryRunner.query(`DROP INDEX IF EXISTS ix_plan_product_id`);
    await queryRunner.query(`
      ALTER TABLE production_plans
        DROP COLUMN IF EXISTS row_version,
        DROP COLUMN IF EXISTS updated_by,
        ALTER COLUMN workshop_id DROP NOT NULL
    `);
  }
}
