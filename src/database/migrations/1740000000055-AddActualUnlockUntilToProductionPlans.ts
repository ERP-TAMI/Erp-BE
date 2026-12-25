import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddActualUnlockUntilToProductionPlans1740000000055 implements MigrationInterface {
  name = 'AddActualUnlockUntilToProductionPlans1740000000055';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "production_plans"
      ADD COLUMN IF NOT EXISTS "actual_unlock_until" timestamptz NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "production_plans"
      DROP COLUMN IF EXISTS "actual_unlock_until"
    `);
  }
}
