import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import {
  AuditEventType,
  RecordStatus,
} from '../../../common/enums/database.enums';
import { ErrorCode } from '../../../common/enums/error-code.enum';
import { AuditService } from '../../audit/audit.service';
import { RequestUser } from '../../auth/jwt-payload.type';
import { Workshop } from '../../master-data/entities/Workshop.entity';
import { ProductionPlan } from '../entities/ProductionPlan.entity';
import { ProductionPlanDay } from '../entities/ProductionPlanDay.entity';
import { TransferWorkshopDto } from './dto';
import {
  addCalendarDays,
  getMonthEndDate,
  getMonthStartDate,
  getTodayVN,
  isDateInYearMonth,
  isSunday,
  listWorkingDaysInRange,
  toIsoDateString,
} from './production-plan-date.util';
import {
  distributeQuantityAcrossDates,
  generateDistributedDaysInRange,
} from './production-plan-distribution.util';
import { ProductionPlansService } from './production-plans.service';
import { ProductionPlansSseService } from './production-plans-sse.service';
import type { ProductionPlanView } from './production-plan.types';

export type TransferWarning = {
  code: 'SOURCE_NOT_FULLY_SCHEDULED' | 'TARGET_CAPACITY_EXCEEDED';
  unallocatedQuantity: number;
  message: string;
};

export type TransferWorkshopResponse = {
  sourcePlan: ProductionPlanView;
  targetPlan: ProductionPlanView;
  targetAction: 'created' | 'merged';
  warnings: TransferWarning[];
};

@Injectable()
export class ProductionPlanTransferService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(ProductionPlan)
    private readonly plansRepo: Repository<ProductionPlan>,
    @InjectRepository(ProductionPlanDay)
    private readonly daysRepo: Repository<ProductionPlanDay>,
    @InjectRepository(Workshop)
    private readonly workshopsRepo: Repository<Workshop>,
    private readonly plansService: ProductionPlansService,
    private readonly auditService: AuditService,
    private readonly sseService: ProductionPlansSseService,
  ) {}

  private isUniqueViolation(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const e = err as { code?: string; driverError?: { code?: string } };
    return e.code === '23505' || e.driverError?.code === '23505';
  }

  async transferWorkshop(
    planId: string,
    dto: TransferWorkshopDto,
    actor: RequestUser,
  ): Promise<TransferWorkshopResponse> {
    const todayVN = getTodayVN();
    const distributionMode = dto.distributionMode ?? 'EVEN';

    const txResult = await this.dataSource.transaction(async (manager) => {
      const planRepo = manager.getRepository(ProductionPlan);
      const dayRepo = manager.getRepository(ProductionPlanDay);
      const wsRepo = manager.getRepository(Workshop);
      const now = new Date();

      // Đọc nhanh để biết productId/targetPeriod trước khi khóa theo thứ tự cố định tránh deadlock A<->B
      const peekSource = await planRepo.findOne({ where: { id: planId } });
      if (!peekSource) {
        throw new NotFoundException({
          code: ErrorCode.PRODUCTION_PLAN_NOT_FOUND,
          message: 'Không tìm thấy dòng kế hoạch nguồn.',
        });
      }

      if (dto.targetWorkshopId === peekSource.workshopId) {
        throw new BadRequestException({
          code: ErrorCode.SAME_WORKSHOP_TRANSFER,
          message: 'Xưởng đích phải khác xưởng nguồn.',
        });
      }

      const targetYear = dto.targetYear ?? peekSource.planYear;
      const targetMonth = dto.targetMonth ?? peekSource.planMonth;
      const targetMonthStart = getMonthStartDate(targetYear, targetMonth);
      const targetMonthEnd = getMonthEndDate(targetYear, targetMonth);

      // Chặn chuyển xưởng sang tháng quá khứ
      if (targetMonthEnd < todayVN) {
        throw new BadRequestException({
          code: ErrorCode.INVALID_DATE_RANGE,
          message: `Không được chuyển kế hoạch sang tháng quá khứ (${String(targetMonth).padStart(2, '0')}/${targetYear}).`,
        });
      }

      let targetStartDate = dto.targetStartDate;
      if (!targetStartDate) {
        if (isDateInYearMonth(todayVN, targetYear, targetMonth)) {
          targetStartDate = isSunday(todayVN)
            ? addCalendarDays(todayVN, 1)
            : todayVN;
          if (targetStartDate > targetMonthEnd)
            targetStartDate = targetMonthEnd;
        } else {
          targetStartDate = targetMonthStart;
        }
      }
      if (targetStartDate < todayVN) {
        throw new BadRequestException({
          code: ErrorCode.INVALID_DATE_RANGE,
          message: `Ngày bắt đầu chuyển xưởng (${targetStartDate}) không được nằm trong quá khứ.`,
        });
      }
      const targetEndDate = dto.targetEndDate ?? targetMonthEnd;

      this.plansService.validateDateBounds(
        targetYear,
        targetMonth,
        targetStartDate,
        targetEndDate,
      );

      const [sourceWorkshop, targetWorkshop, peekTarget] = await Promise.all([
        wsRepo.findOne({ where: { id: peekSource.workshopId } }),
        wsRepo.findOne({ where: { id: dto.targetWorkshopId } }),
        planRepo.findOne({
          where: {
            productId: peekSource.productId,
            workshopId: dto.targetWorkshopId,
            planYear: targetYear,
            planMonth: targetMonth,
          },
        }),
      ]);

      if (!targetWorkshop) {
        throw new NotFoundException({
          code: ErrorCode.RESOURCE_NOT_FOUND,
          message: 'Không tìm thấy xưởng đích.',
        });
      }
      if (targetWorkshop.status !== RecordStatus.ACTIVE) {
        throw new BadRequestException({
          code: ErrorCode.WORKSHOP_INACTIVE,
          message: `Xưởng đích ${targetWorkshop.name} đang ngừng hoạt động.`,
        });
      }

      // Khóa theo thứ tự id tăng dần để tránh deadlock khi có 2 lệnh chuyển ngược chiều A->B và B->A
      let sourcePlan: ProductionPlan;
      let targetPlan: ProductionPlan | null = null;
      if (peekTarget && peekTarget.id < planId) {
        targetPlan = await planRepo.findOne({
          where: { id: peekTarget.id },
          lock: { mode: 'pessimistic_write' },
        });
        sourcePlan = await this.plansService.lockPlanOrThrow(
          manager,
          planId,
          dto.rowVersion,
        );
      } else {
        sourcePlan = await this.plansService.lockPlanOrThrow(
          manager,
          planId,
          dto.rowVersion,
        );
        targetPlan = await planRepo.findOne({
          where: {
            productId: sourcePlan.productId,
            workshopId: dto.targetWorkshopId,
            planYear: targetYear,
            planMonth: targetMonth,
          },
          lock: { mode: 'pessimistic_write' },
        });
      }

      const sourceDays = await dayRepo.find({
        where: { productionPlanId: sourcePlan.id },
      });

      const sourceTotalActual = sourceDays.reduce(
        (sum, d) => sum + d.actualQuantity,
        0,
      );
      const maxTransferable = Math.max(
        0,
        sourcePlan.plannedQuantity - sourceTotalActual,
      );
      if (dto.transferQuantity <= 0 || dto.transferQuantity > maxTransferable) {
        throw new BadRequestException({
          code: ErrorCode.INVALID_TRANSFER_QUANTITY,
          message: `Số lượng chuyển phải nằm trong khoảng 1 đến ${maxTransferable} (phần chưa sản xuất của xưởng nguồn).`,
        });
      }

      const sourceLabel =
        await this.plansService.buildPlanTargetLabel(sourcePlan);

      // 1. Giảm kế hoạch xưởng nguồn, giữ nguyên toàn bộ lịch sử sản lượng đã chạy
      const oldSourcePlanned = sourcePlan.plannedQuantity;
      const nextSourcePlanned = oldSourcePlanned - dto.transferQuantity;
      const remainingOnSource = Math.max(
        0,
        nextSourcePlanned - sourceTotalActual,
      );

      const todayRow = sourceDays.find(
        (d) => toIsoDateString(d.planDate) === todayVN,
      );
      const cutoffDate =
        (todayRow?.actualQuantity ?? 0) > 0
          ? todayVN
          : addCalendarDays(todayVN, -1);
      const sourceFutureStart = addCalendarDays(cutoffDate, 1);
      const srcMonthStart = getMonthStartDate(
        sourcePlan.planYear,
        sourcePlan.planMonth,
      );
      const srcMonthEnd = getMonthEndDate(
        sourcePlan.planYear,
        sourcePlan.planMonth,
      );

      const futureSourceDays = sourceDays.filter(
        (d) => (toIsoDateString(d.planDate) ?? '') >= sourceFutureStart,
      );

      let sourceUnallocated = 0;

      if (remainingOnSource === 0) {
        // Chuyển toàn bộ phần tồn: đưa kế hoạch các ngày tương lai về 0, giữ nguyên actual lịch sử
        for (const row of futureSourceDays) {
          row.plannedQuantity = 0;
          row.isManualOverride = false;
        }
        if (futureSourceDays.length > 0) await dayRepo.save(futureSourceDays);
        const srcStart = toIsoDateString(sourcePlan.startDate);
        if (
          cutoffDate >= srcMonthStart &&
          cutoffDate <= srcMonthEnd &&
          (!srcStart || cutoffDate >= srcStart)
        ) {
          sourcePlan.endDate = cutoffDate;
        }
      } else {
        // Chuyển một phần: tái phân bổ phần còn giữ lại trên xưởng nguồn, không kéo ra trước tháng/startDate
        const srcPlanStart =
          toIsoDateString(sourcePlan.startDate) ?? srcMonthStart;
        const srcRescheduleStart = [
          sourceFutureStart,
          srcMonthStart,
          srcPlanStart,
        ].reduce((latest, d) => (d > latest ? d : latest));
        const srcEnd = toIsoDateString(sourcePlan.endDate) ?? srcMonthEnd;

        const allSrcWorkingDates =
          srcRescheduleStart <= srcEnd
            ? listWorkingDaysInRange(srcRescheduleStart, srcEnd, false)
            : [];

        const byDate = new Map(
          sourceDays.map((d) => [toIsoDateString(d.planDate) ?? '', d]),
        );

        // Giữ nguyên các ngày khóa tay trong tương lai ở xưởng nguồn
        let lockedFutureSourceQty = 0;
        const lockedDateSet = new Set<string>();
        for (const row of futureSourceDays) {
          const dStr = toIsoDateString(row.planDate) ?? '';
          if (row.isManualOverride) {
            lockedDateSet.add(dStr);
            lockedFutureSourceQty += row.plannedQuantity;
          }
        }

        const editableSrcWorkingDates = allSrcWorkingDates.filter(
          (d) => !lockedDateSet.has(d),
        );
        const qtyToRedistribute = Math.max(
          0,
          remainingOnSource - lockedFutureSourceQty,
        );

        const redistributed = distributeQuantityAcrossDates(
          qtyToRedistribute,
          editableSrcWorkingDates,
          'EVEN',
        );
        sourceUnallocated = redistributed.unallocatedQuantity;

        const toSave: ProductionPlanDay[] = [];
        const targetDateSet = new Set(editableSrcWorkingDates);

        for (const row of futureSourceDays) {
          const dStr = toIsoDateString(row.planDate) ?? '';
          if (row.isManualOverride) continue;
          if (!targetDateSet.has(dStr) && row.plannedQuantity !== 0) {
            row.plannedQuantity = 0;
            toSave.push(row);
          }
        }

        for (const entry of redistributed.days) {
          const existing = byDate.get(entry.planDate);
          if (existing) {
            existing.plannedQuantity = entry.plannedQuantity;
            toSave.push(existing);
          } else if (entry.plannedQuantity > 0) {
            toSave.push(
              dayRepo.create({
                productionPlanId: sourcePlan.id,
                planDate: entry.planDate,
                plannedQuantity: entry.plannedQuantity,
                actualQuantity: 0,
                isManualOverride: false,
              }),
            );
          }
        }
        if (toSave.length > 0) await dayRepo.save(toSave);
      }

      sourcePlan.plannedQuantity = nextSourcePlanned;
      sourcePlan.rowVersion = Number(sourcePlan.rowVersion) + 1;
      sourcePlan.updatedBy = actor.id;
      sourcePlan.updatedAt = now;
      await planRepo.save(sourcePlan);

      // 2. Tạo mới hoặc cộng dồn xưởng đích & TỰ ĐỘNG RẢI NGÀY
      const targetAction: 'created' | 'merged' = targetPlan
        ? 'merged'
        : 'created';

      const distributedForTarget = generateDistributedDaysInRange(
        dto.transferQuantity,
        targetStartDate,
        targetEndDate,
        distributionMode,
        targetWorkshop.dailyCapacity > 0
          ? targetWorkshop.dailyCapacity
          : undefined,
        false,
      );

      if (!targetPlan) {
        try {
          targetPlan = await planRepo.save(
            planRepo.create({
              productId: sourcePlan.productId,
              workshopId: dto.targetWorkshopId,
              planYear: targetYear,
              planMonth: targetMonth,
              plannedQuantity: dto.transferQuantity,
              startDate: targetStartDate,
              endDate: targetEndDate,
              note:
                dto.note?.trim() ||
                `Nhận chuyển ${dto.transferQuantity} sp từ ${sourceWorkshop?.name ?? 'xưởng nguồn'}`,
              rowVersion: 1,
              createdBy: actor.id,
              updatedBy: actor.id,
              createdAt: now,
              updatedAt: now,
            }),
          );
        } catch (err: unknown) {
          if (this.isUniqueViolation(err)) {
            throw new ConflictException({
              code: ErrorCode.DUPLICATE_PRODUCTION_PLAN,
              message: `Xưởng đích ${targetWorkshop.name} vừa có kế hoạch mới cho sản phẩm này trong tháng ${String(targetMonth).padStart(2, '0')}/${targetYear}. Vui lòng tải lại và thử lại.`,
            });
          }
          throw err;
        }

        const targetDaysToCreate = distributedForTarget.days
          .filter((d) => d.plannedQuantity > 0)
          .map((d) =>
            dayRepo.create({
              productionPlanId: targetPlan!.id,
              planDate: d.planDate,
              plannedQuantity: d.plannedQuantity,
              actualQuantity: 0,
              isManualOverride: false,
            }),
          );
        if (targetDaysToCreate.length > 0) {
          await dayRepo.save(targetDaysToCreate);
        }
      } else {
        targetPlan.plannedQuantity += dto.transferQuantity;
        const prevStart = toIsoDateString(targetPlan.startDate);
        const prevEnd = toIsoDateString(targetPlan.endDate);
        if (!prevStart || targetStartDate < prevStart) {
          targetPlan.startDate = targetStartDate;
        }
        if (!prevEnd || targetEndDate > prevEnd) {
          targetPlan.endDate = targetEndDate;
        }
        targetPlan.rowVersion = Number(targetPlan.rowVersion) + 1;
        targetPlan.updatedBy = actor.id;
        targetPlan.updatedAt = now;
        await planRepo.save(targetPlan);

        const existingTargetDays = await dayRepo.find({
          where: { productionPlanId: targetPlan.id },
        });
        const targetByDate = new Map(
          existingTargetDays.map((d) => [toIsoDateString(d.planDate) ?? '', d]),
        );
        const targetToSave: ProductionPlanDay[] = [];

        for (const d of distributedForTarget.days) {
          if (d.plannedQuantity <= 0) continue;
          const existing = targetByDate.get(d.planDate);
          if (existing) {
            existing.plannedQuantity += d.plannedQuantity;
            targetToSave.push(existing);
          } else {
            targetToSave.push(
              dayRepo.create({
                productionPlanId: targetPlan.id,
                planDate: d.planDate,
                plannedQuantity: d.plannedQuantity,
                actualQuantity: 0,
                isManualOverride: false,
              }),
            );
          }
        }
        if (targetToSave.length > 0) await dayRepo.save(targetToSave);
      }

      const warnings: TransferWarning[] = [];
      if (sourceUnallocated > 0) {
        warnings.push({
          code: 'SOURCE_NOT_FULLY_SCHEDULED',
          unallocatedQuantity: sourceUnallocated,
          message: `Còn ${sourceUnallocated} sp tại ${sourceWorkshop?.name ?? 'xưởng nguồn'} chưa xếp được ngày chạy.`,
        });
      }
      if (distributedForTarget.unallocatedQuantity > 0) {
        warnings.push({
          code: 'TARGET_CAPACITY_EXCEEDED',
          unallocatedQuantity: distributedForTarget.unallocatedQuantity,
          message: `Còn ${distributedForTarget.unallocatedQuantity} sp chưa xếp được tại ${targetWorkshop.name} trong khoảng ${targetStartDate} – ${targetEndDate}. Hãy kéo dài ngày kết thúc hoặc giảm số lượng chuyển.`,
        });
      }

      // 3. Ghi Audit Log cho cả xưởng nguồn & xưởng đích
      const reason =
        dto.note?.trim() ||
        `Chuyển ${dto.transferQuantity} sp từ ${sourceWorkshop?.name ?? 'xưởng cũ'} sang ${targetWorkshop.name}`;

      await this.auditService.recordEntityChange(manager, {
        aggregateType: 'ProductionPlan',
        aggregateId: sourcePlan.id,
        actorId: actor.id,
        actorRole: actor.roleCode,
        targetLabel: sourceLabel,
        eventType: AuditEventType.UPDATED,
        reason,
        changes: [
          {
            fieldName: 'plannedQuantity',
            oldValue: oldSourcePlanned,
            newValue: nextSourcePlanned,
          },
          {
            fieldName: 'transferredOutQuantity',
            oldValue: 0,
            newValue: dto.transferQuantity,
          },
        ],
      });

      const targetLabel =
        await this.plansService.buildPlanTargetLabel(targetPlan);
      await this.auditService.recordEntityChange(manager, {
        aggregateType: 'ProductionPlan',
        aggregateId: targetPlan.id,
        actorId: actor.id,
        actorRole: actor.roleCode,
        targetLabel,
        eventType:
          targetAction === 'created'
            ? AuditEventType.CREATED
            : AuditEventType.UPDATED,
        reason,
        changes: [
          {
            fieldName: 'transferredInQuantity',
            oldValue: 0,
            newValue: dto.transferQuantity,
          },
          {
            fieldName: 'plannedQuantity',
            oldValue:
              targetAction === 'created'
                ? null
                : targetPlan.plannedQuantity - dto.transferQuantity,
            newValue: targetPlan.plannedQuantity,
          },
        ],
      });

      return {
        sourcePlanId: sourcePlan.id,
        sourceWorkshopId: sourcePlan.workshopId,
        sourceYear: sourcePlan.planYear,
        sourceMonth: sourcePlan.planMonth,
        targetPlanId: targetPlan.id,
        targetYear,
        targetMonth,
        targetAction,
        warnings,
      };
    });

    await this.sseService.emitPlanEvent({
      event: 'plans:transferred',
      workshopIds: [txResult.sourceWorkshopId, dto.targetWorkshopId],
      periods: [
        { year: txResult.sourceYear, month: txResult.sourceMonth },
        { year: txResult.targetYear, month: txResult.targetMonth },
      ],
      planIds: [txResult.sourcePlanId, txResult.targetPlanId],
      actorId: actor.id,
      timestamp: new Date().toISOString(),
    });

    const [hydratedSource, hydratedTarget] =
      await this.plansService.hydratePlansByIds(
        [txResult.sourcePlanId, txResult.targetPlanId],
        todayVN,
      );

    return {
      sourcePlan: hydratedSource,
      targetPlan: hydratedTarget,
      targetAction: txResult.targetAction,
      warnings: txResult.warnings,
    };
  }
}
