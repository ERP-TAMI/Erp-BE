import { Entity, Column, PrimaryGeneratedColumn } from 'typeorm';

@Entity('production_plans')
export class ProductionPlan {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'product_id' })
  productId: string;

  @Column({ type: 'uuid', name: 'workshop_id' })
  workshopId: string;

  @Column({ type: 'smallint', name: 'plan_month' })
  planMonth: number;

  @Column({ type: 'smallint', name: 'plan_year' })
  planYear: number;

  @Column({ type: 'int', name: 'planned_quantity' })
  plannedQuantity: number;

  @Column({ type: 'date', nullable: true, name: 'start_date' })
  startDate: string | Date | null;

  @Column({ type: 'date', nullable: true, name: 'end_date' })
  endDate: string | Date | null;

  @Column({ type: 'text', nullable: true })
  note: string | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'actual_unlock_until' })
  actualUnlockUntil: Date | null;

  @Column({ type: 'uuid', nullable: true, name: 'spillover_from_plan_id' })
  spilloverFromPlanId: string | null;

  @Column({ type: 'int', default: 0, name: 'spillover_quantity' })
  spilloverQuantity: number;

  @Column({ type: 'bigint', default: 1, name: 'row_version' })
  rowVersion: number;

  @Column({ type: 'uuid', nullable: true, name: 'created_by' })
  createdBy: string | null;

  @Column({ type: 'uuid', nullable: true, name: 'updated_by' })
  updatedBy: string | null;

  @Column({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date;

  @Column({ type: 'timestamptz', name: 'updated_at' })
  updatedAt: Date;
}
