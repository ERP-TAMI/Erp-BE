import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ErrorCode } from '../../../common/enums/error-code.enum';
import { RequestUser } from '../../auth/jwt-payload.type';
import { UserWorkshop } from '../entities/UserWorkshop.entity';
import { addCalendarDays } from './production-plan-date.util';
import type {
  ProductionPlanCapabilities,
  WorkshopAccessScope,
} from './production-plan.types';

export const PRODUCTION_PLAN_PERMISSIONS = {
  VIEW: 'production_plans.view',
  MANAGE: 'production_plans.manage',
  ACTUALS_UPDATE: 'production_plans.actuals.update',
  EXPORT: 'production_plans.export',
  ASSIGNMENTS_MANAGE: 'production_plans.assignments.manage',
} as const;

@Injectable()
export class ProductionPlansPolicy {
  constructor(
    @InjectRepository(UserWorkshop)
    private readonly userWorkshops: Repository<UserWorkshop>,
  ) {}

  isFullAccessRole(roleCode: string): boolean {
    const normalized = roleCode.trim().toUpperCase();
    return normalized === 'SA' || normalized === 'TPKH';
  }

  isNvkh(roleCode: string): boolean {
    return roleCode.trim().toUpperCase() === 'NVKH';
  }

  /**
   * Luôn đọc trực tiếp danh sách xưởng được gán từ bảng `user_workshops` đối với `NVKH`
   * để mọi thay đổi phân công có hiệu lực ngay lập tức (0 giây trễ).
   */
  async resolveWorkshopScope(user: RequestUser): Promise<WorkshopAccessScope> {
    if (!this.isNvkh(user.roleCode)) {
      return { mode: 'ALL' };
    }
    const rows = await this.userWorkshops.find({
      where: { userId: user.id },
      select: ['workshopId'],
    });
    return {
      mode: 'SCOPED',
      workshopIds: rows.map((row) => row.workshopId),
    };
  }

  assertWorkshopAccess(scope: WorkshopAccessScope, workshopId: string): void {
    if (scope.mode === 'ALL') return;
    if (!scope.workshopIds.includes(workshopId)) {
      throw new ForbiddenException({
        code: ErrorCode.WORKSHOP_ACCESS_DENIED,
        message: 'Bạn không được phân công phụ trách xưởng sản xuất này.',
      });
    }
  }

  assertActualDateAllowed(
    user: RequestUser,
    planDate: string,
    todayVN: string,
    actualUnlockUntil?: Date | null,
  ): void {
    if (this.isFullAccessRole(user.roleCode)) return;
    if (planDate > todayVN) {
      throw new BadRequestException({
        code: ErrorCode.FUTURE_ACTUAL_NOT_ALLOWED,
        message: `Không được nhập sản lượng thực tế cho ngày tương lai (${planDate}).`,
      });
    }
    const yesterdayVN = addCalendarDays(todayVN, -1);
    if (planDate < yesterdayVN) {
      const isUnlocked = Boolean(
        actualUnlockUntil && actualUnlockUntil.getTime() > Date.now(),
      );
      if (!isUnlocked) {
        throw new BadRequestException({
          code: ErrorCode.PAST_ACTUAL_LOCKED,
          message: `NVKH chỉ được nhập thực tế cho hôm nay và hôm qua (${yesterdayVN} – ${todayVN}). Liên hệ TPKH mở khóa chấm bù cho kế hoạch này.`,
        });
      }
    }
  }

  getCapabilities(user: RequestUser): ProductionPlanCapabilities {
    const isSa = user.roleCode.trim().toUpperCase() === 'SA';
    const isFull = this.isFullAccessRole(user.roleCode);
    const has = (perm: string) => isSa || user.permissions.includes(perm);

    return {
      canView: has(PRODUCTION_PLAN_PERMISSIONS.VIEW),
      canManagePlans: has(PRODUCTION_PLAN_PERMISSIONS.MANAGE),
      canDeletePlans: has(PRODUCTION_PLAN_PERMISSIONS.MANAGE),
      canUpdateActuals: has(PRODUCTION_PLAN_PERMISSIONS.ACTUALS_UPDATE),
      canManageAssignments: has(PRODUCTION_PLAN_PERMISSIONS.ASSIGNMENTS_MANAGE),
      canExport: has(PRODUCTION_PLAN_PERMISSIONS.EXPORT),
      canImport: has(PRODUCTION_PLAN_PERMISSIONS.MANAGE),
      canEditFutureActuals: isFull,
      canEditPastActuals: has(PRODUCTION_PLAN_PERMISSIONS.ACTUALS_UPDATE),
    };
  }
}
