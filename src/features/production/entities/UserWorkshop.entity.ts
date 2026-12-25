import { Entity, Column, PrimaryColumn } from 'typeorm';

@Entity('user_workshops')
export class UserWorkshop {
  @PrimaryColumn({ type: 'uuid', name: 'user_id' })
  userId: string;

  @PrimaryColumn({ type: 'uuid', name: 'workshop_id' })
  workshopId: string;

  @Column({ type: 'uuid', nullable: true, name: 'assigned_by' })
  assignedBy: string | null;

  @Column({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date;
}
