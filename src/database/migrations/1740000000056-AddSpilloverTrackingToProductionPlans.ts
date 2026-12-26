import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSpilloverTrackingToProductionPlans1740000000056 implements MigrationInterface {
  name = 'AddSpilloverTrackingToProductionPlans1740000000056';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "production_plans"
      ADD COLUMN IF NOT EXISTS "spillover_from_plan_id" uuid NULL REFERENCES "production_plans"("id") ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS "spillover_quantity" integer NOT NULL DEFAULT 0 CHECK ("spillover_quantity" >= 0)
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_production_plans_spillover_from"
      ON "production_plans" ("spillover_from_plan_id")
      WHERE "spillover_from_plan_id" IS NOT NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS "idx_production_plans_spillover_from"
    `);
    await queryRunner.query(`
      ALTER TABLE "production_plans"
      DROP COLUMN IF EXISTS "spillover_quantity",
      DROP COLUMN IF EXISTS "spillover_from_plan_id"
    `);
  }
}
