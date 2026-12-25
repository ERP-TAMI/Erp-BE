import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AuditEventType } from '../../../common/enums/database.enums';
import { ErrorCode } from '../../../common/enums/error-code.enum';
import { AuditService } from '../../audit/audit.service';
import { EntityFieldChange } from '../../audit/entity-diff.util';
import { RequestUser } from '../../auth/jwt-payload.type';
import { Workshop } from '../../master-data/entities/Workshop.entity';
import { ProductionPlan } from '../entities/ProductionPlan.entity';
import { ProductionPlanDay } from '../entities/ProductionPlanDay.entity';
import {
  ForecastPlanDto,
  ForecastScenarioDto,
  RecalculatePlanDto,
  RedistributePlanDto,
} from './dto';
import {
  addCalendarDays,
  countWorkingDaysInRange,
  getMonthEndDate,
  getMonthStartDate,
  getNextYearMonth,
  getTodayVN,
  isSunday,
  isWorkingDay,
  listWorkingDaysInRange,
  toIsoDateString,
} from './production-plan-date.util';
import {
  HEALTH_GREEN_MIN_RATE,
  HEALTH_YELLOW_MIN_RATE,
  roundRate,
} from './production-plan-metrics.service';
import { ProductionPlansPolicy } from './production-plans.policy';
import { ProductionPlansService } from './production-plans.service';
import { ProductionPlansSseService } from './production-plans-sse.service';
import type {
  FeasibilityStatus,
  MonthlyOverflowWarning,
  ProductionPlanView,
} from './production-plan.types';

const MAX_SPILLOVER_MONTHS = 6;

export type RecalculatePlanResponse = {
  plan: ProductionPlanView;
  recalculationReport: {
    shortfallDistributed: number;
    updatedDates: string[];
    skippedLockedDates: string[];
    capacityExceededDays: Array<{
      planDate: string;
      plannedQuantity: number;
      dailyCapacity: number;
    }>;
  };
};

export type ForecastScenarioResult = {
  label: string;
  mode: ForecastScenarioDto['mode'];
  effectiveDailyRate: number;
  remainingQuantity: number;
  workingDaysNeeded: number;
  projectedFinishDate: string | null;
  spillsIntoNextMonth: boolean;
  spilloverMonthCount: number;
  exceedsPlanEndDate: boolean;
  exceedsProductDeadline: boolean;
  exceedsPoDeadline: boolean;
  capacityUtilizationPercent: number | null;
  feasibilityStatus: FeasibilityStatus;
  averageActualPerDay: number | null;
  averageCompletionPct: number | null;
  recommendation: 'split_workshop' | null;
  simulatedDays: Array<{ planDate: string; plannedQuantity: number }>;
};

export type RedistributePlanResponse = {
  primaryPlan: ProductionPlanView;
  affectedSpilloverPlans: Array<{
    id: string;
    planYear: number;
    planMonth: number;
    action: 'created' | 'updated' | 'cleared';
    plannedQuantity: number;
  }>;
  monthlyWarning: MonthlyOverflowWarning | null;
};

@Injectable()
export class DynamicTargetEngineService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(ProductionPlan)
    private readonly plansRepo: Repository<ProductionPlan>,
    @InjectRepository(ProductionPlanDay)
    private readonly daysRepo: Repository<ProductionPlanDay>,
    @InjectRepository(Workshop)
    private readonly workshopsRepo: Repository<Workshop>,
    private readonly policy: ProductionPlansPolicy,
    private readonly plansService: ProductionPlansService,
    private readonly auditService: AuditService,
    private readonly sseService: ProductionPlansSseService,
  ) {}

  async recalculate(
    planId: string,
    dto: RecalculatePlanDto,
    actor: RequestUser,
  ): Promise<RecalculatePlanResponse> {
    const plan = await this.plansRepo.findOne({ where: { id: planId } });
    if (!plan) {
      throw new NotFoundException({
        code: ErrorCode.PRODUCTION_PLAN_NOT_FOUND,
        message: 'Không tìm thấy dòng kế hoạch sản xuất.',
      });
    }
    if (
      dto.rowVersion !== undefined &&
      Number(plan.rowVersion) !== dto.rowVersion
    ) {
      throw new ConflictException({
        code: ErrorCode.STALE_PLAN_VERSION,
        message:
          'Dòng kế hoạch đã bị thay đổi bởi người khác. Vui lòng tải lại.',
      });
    }

    const todayVN = getTodayVN();
    const workshop = await this.workshopsRepo.findOne({
      where: { id: plan.workshopId },
    });
    const dailyCapacity = workshop?.dailyCapacity ?? 0;
    const label = await this.plansService.buildPlanTargetLabel(plan);

    const report = await this.dataSource.transaction(async (manager) => {
      const dayRepo = manager.getRepository(ProductionPlanDay);
      const planRepo = manager.getRepository(ProductionPlan);
      const existingDays = await dayRepo.find({
        where: { productionPlanId: plan.id },
      });

      const byDate = new Map(
        existingDays.map((d) => [toIsoDateString(d.planDate) ?? '', d]),
      );
      const todayRow = byDate.get(todayVN);
      const hasTodayActual = (todayRow?.actualQuantity ?? 0) > 0;
      const cutoffDate = hasTodayActual
        ? todayVN
        : addCalendarDays(todayVN, -1);

      let shortfall = 0;
      for (const row of existingDays) {
        const dStr = toIsoDateString(row.planDate) ?? '';
        if (dStr <= cutoffDate) {
          shortfall += row.plannedQuantity - row.actualQuantity;
        }
      }

      const monthEnd = getMonthEndDate(plan.planYear, plan.planMonth);
      const targetEnd = toIsoDateString(plan.endDate) ?? monthEnd;
      const startCandidate = addCalendarDays(cutoffDate, 1);
      const rangeStart =
        startCandidate < getMonthStartDate(plan.planYear, plan.planMonth)
          ? getMonthStartDate(plan.planYear, plan.planMonth)
          : startCandidate;

      const futureWorkingDates = listWorkingDaysInRange(
        rangeStart,
        targetEnd <= monthEnd ? targetEnd : monthEnd,
        false,
      );

      const skippedLockedDates: string[] = [];
      const editableDates: string[] = [];
      for (const dStr of futureWorkingDates) {
        const row = byDate.get(dStr);
        if (row?.isManualOverride && !dto.overrideLockedDays) {
          skippedLockedDates.push(dStr);
        } else {
          editableDates.push(dStr);
        }
      }

      const updatedDates: string[] = [];
      const capacityExceededDays: RecalculatePlanResponse['recalculationReport']['capacityExceededDays'] =
        [];
      const changes: EntityFieldChange[] = [];

      if (shortfall !== 0 && editableDates.length > 0) {
        const n = editableDates.length;
        const deltaBase =
          shortfall >= 0 ? Math.floor(shortfall / n) : Math.ceil(shortfall / n);
        let remainder = shortfall - deltaBase * n;
        const toSave: ProductionPlanDay[] = [];

        for (const dStr of editableDates) {
          let delta = deltaBase;
          if (remainder > 0) {
            delta += 1;
            remainder -= 1;
          } else if (remainder < 0) {
            delta -= 1;
            remainder += 1;
          }

          const existing = byDate.get(dStr);
          const oldQty = existing?.plannedQuantity ?? 0;
          const nextQty = Math.max(0, oldQty + delta);

          if (nextQty !== oldQty) {
            updatedDates.push(dStr);
            changes.push({
              fieldName: `${dStr}::plannedQuantityDay`,
              oldValue: oldQty,
              newValue: nextQty,
            });
            if (existing) {
              existing.plannedQuantity = nextQty;
              if (dto.overrideLockedDays) existing.isManualOverride = false;
              toSave.push(existing);
            } else {
              const created = dayRepo.create({
                productionPlanId: plan.id,
                planDate: dStr,
                plannedQuantity: nextQty,
                actualQuantity: 0,
                isManualOverride: false,
              });
              byDate.set(dStr, created);
              toSave.push(created);
            }
          }

          if (dailyCapacity > 0 && nextQty > dailyCapacity) {
            capacityExceededDays.push({
              planDate: dStr,
              plannedQuantity: nextQty,
              dailyCapacity,
            });
          }
        }

        if (toSave.length > 0) {
          await dayRepo.save(toSave);
        }
      }

      plan.rowVersion = Number(plan.rowVersion) + 1;
      plan.updatedBy = actor.id;
      plan.updatedAt = new Date();
      await planRepo.save(plan);

      await this.auditService.recordEntityChange(manager, {
        aggregateType: 'ProductionPlan',
        aggregateId: plan.id,
        actorId: actor.id,
        actorRole: actor.roleCode,
        targetLabel: label,
        eventType: AuditEventType.UPDATED,
        reason: `Tái cân đối tự động phần thiếu/dư (${shortfall >= 0 ? '+' : ''}${shortfall} sp)`,
        changes,
      });

      return {
        shortfallDistributed: shortfall,
        updatedDates,
        skippedLockedDates,
        capacityExceededDays,
      };
    });

    await this.sseService.emitPlanEvent({
      event: 'plans:updated',
      workshopIds: [plan.workshopId],
      periods: [{ year: plan.planYear, month: plan.planMonth }],
      planIds: [plan.id],
      actorId: actor.id,
      timestamp: new Date().toISOString(),
    });

    const [hydrated] = await this.plansService.hydratePlansByIds(
      [plan.id],
      todayVN,
    );
    return { plan: hydrated, recalculationReport: report };
  }

  async forecast(
    planId: string,
    dto: ForecastPlanDto,
    user: RequestUser,
  ): Promise<{ results: ForecastScenarioResult[] }> {
    const plan = await this.plansRepo.findOne({ where: { id: planId } });
    if (!plan) {
      throw new NotFoundException({
        code: ErrorCode.PRODUCTION_PLAN_NOT_FOUND,
        message: 'Không tìm thấy dòng kế hoạch sản xuất.',
      });
    }

    const scope = await this.policy.resolveWorkshopScope(user);
    this.policy.assertWorkshopAccess(scope, plan.workshopId);

    const todayVN = getTodayVN();
    const [view] = await this.plansService.hydratePlans([plan], todayVN);

    const remainingQuantity = Math.max(
      0,
      view.plannedQuantity - view.totalActualQuantity,
    );
    const todayEntry = view.days.find((d) => d.planDate === todayVN);
    const defaultStart =
      (todayEntry?.actualQuantity ?? 0) > 0 || isSunday(todayVN)
        ? addCalendarDays(todayVN, 1)
        : todayVN;

    const monthEnd = getMonthEndDate(view.planYear, view.planMonth);
    const planEndDate = view.endDate ?? monthEnd;

    const results = dto.scenarios.map((scenario, idx) =>
      this.simulateScenario(
        scenario,
        idx,
        view,
        remainingQuantity,
        defaultStart,
        monthEnd,
        planEndDate,
      ),
    );

    return { results };
  }

  private simulateScenario(
    scenario: ForecastScenarioDto,
    index: number,
    view: ProductionPlanView,
    remainingQuantity: number,
    defaultStart: string,
    monthEnd: string,
    planEndDate: string,
  ): ForecastScenarioResult {
    const label =
      scenario.label?.trim() || `Kịch bản ${index === 0 ? 'A' : 'B'}`;
    const includeSundays = Boolean(scenario.includeSundays);
    const startDate = scenario.startDate ?? defaultStart;

    let effectiveDailyRate = 0;

    // Tính thống kê tốc độ thực tế trung bình dùng cho cả BY_AVERAGE_ACTUAL và hiển thị tham khảo
    const actualDays = view.days.filter((d) => d.actualQuantity > 0);
    const averageActualPerDay =
      actualDays.length > 0
        ? roundRate(view.totalActualQuantity / actualDays.length)
        : null;
    const daysWithBoth = actualDays.filter((d) => d.plannedQuantity > 0);
    const averageCompletionPct =
      daysWithBoth.length > 0
        ? roundRate(
            (daysWithBoth.reduce(
              (sum, d) => sum + d.actualQuantity / d.plannedQuantity,
              0,
            ) /
              daysWithBoth.length) *
              100,
          )
        : null;

    if (scenario.mode === 'BY_AVERAGE_ACTUAL') {
      effectiveDailyRate =
        averageActualPerDay !== null && averageActualPerDay > 0
          ? Math.max(1, Math.ceil(averageActualPerDay))
          : 0;
    } else if (scenario.mode === 'BY_DAILY_RATE') {
      effectiveDailyRate = Math.max(
        1,
        Math.round(
          scenario.dailyRate ??
            view.metrics.feasibility.avgDailyActual ??
            (view.workshopDailyCapacity > 0 ? view.workshopDailyCapacity : 50),
        ),
      );
    } else if (scenario.mode === 'BY_END_DATE') {
      const targetEnd = scenario.targetEndDate ?? planEndDate;
      const workingDays = Math.max(
        1,
        countWorkingDaysInRange(startDate, targetEnd, includeSundays),
      );
      effectiveDailyRate =
        remainingQuantity > 0 ? Math.ceil(remainingQuantity / workingDays) : 0;
    } else if (scenario.mode === 'BY_WORKERS') {
      const workers = scenario.workerCount ?? 10;
      const perWorker = scenario.outputPerWorkerPerDay ?? 5;
      effectiveDailyRate = Math.max(1, Math.floor(workers * perWorker));
    } else {
      // BY_OVERTIME
      const base =
        scenario.baseDailyRate ??
        view.metrics.feasibility.avgDailyActual ??
        (view.workshopDailyCapacity > 0 ? view.workshopDailyCapacity : 50);
      const otHours = scenario.overtimeHoursPerDay ?? 2;
      const hourly = scenario.hourlyOutput ?? Math.max(1, Math.round(base / 8));
      effectiveDailyRate = Math.max(1, Math.floor(base + otHours * hourly));
    }

    const simulatedDays: Array<{ planDate: string; plannedQuantity: number }> =
      [];
    let left = remainingQuantity;
    let cursor = startDate;
    let safety = 0;
    const touchedMonths = new Set<string>();

    while (left > 0 && effectiveDailyRate > 0 && safety < 400) {
      if (isWorkingDay(cursor, includeSundays)) {
        const qty = Math.min(left, effectiveDailyRate);
        simulatedDays.push({ planDate: cursor, plannedQuantity: qty });
        left -= qty;
        touchedMonths.add(cursor.slice(0, 7));
      }
      cursor = addCalendarDays(cursor, 1);
      safety += 1;
    }

    const projectedFinishDate =
      simulatedDays.length > 0
        ? simulatedDays[simulatedDays.length - 1].planDate
        : null;
    const baseMonthKey = `${view.planYear}-${String(view.planMonth).padStart(2, '0')}`;
    const spilloverMonthCount = [...touchedMonths].filter(
      (m) => m > baseMonthKey,
    ).length;

    const capacityUtilizationPercent =
      view.workshopDailyCapacity > 0
        ? roundRate((effectiveDailyRate / view.workshopDailyCapacity) * 100)
        : null;

    const exceedsPlanEndDate = Boolean(
      projectedFinishDate && projectedFinishDate > planEndDate,
    );
    const exceedsProductDeadline = Boolean(
      view.productDeadline &&
      projectedFinishDate &&
      projectedFinishDate > view.productDeadline,
    );
    const exceedsPoDeadline = Boolean(
      view.poDeadline &&
      projectedFinishDate &&
      projectedFinishDate > view.poDeadline,
    );

    const producedBeforeTargetEnd =
      view.totalActualQuantity +
      simulatedDays
        .filter((d) => d.planDate <= planEndDate)
        .reduce((sum, d) => sum + d.plannedQuantity, 0);
    const rateAtTargetEnd =
      view.plannedQuantity > 0
        ? (producedBeforeTargetEnd / view.plannedQuantity) * 100
        : 100;

    let feasibilityStatus: FeasibilityStatus = 'on_track';
    if (remainingQuantity === 0) {
      feasibilityStatus = 'completed';
    } else if (effectiveDailyRate <= 0) {
      feasibilityStatus = 'not_started';
    } else if (
      rateAtTargetEnd < HEALTH_YELLOW_MIN_RATE ||
      (capacityUtilizationPercent !== null && capacityUtilizationPercent > 115)
    ) {
      feasibilityStatus = 'off_track';
    } else if (
      rateAtTargetEnd < HEALTH_GREEN_MIN_RATE ||
      exceedsPlanEndDate ||
      exceedsProductDeadline ||
      exceedsPoDeadline
    ) {
      feasibilityStatus = 'at_risk';
    }

    const recommendation: 'split_workshop' | null =
      remainingQuantity > 0 &&
      effectiveDailyRate > 0 &&
      (exceedsPoDeadline ||
        exceedsProductDeadline ||
        (capacityUtilizationPercent !== null &&
          capacityUtilizationPercent > 100))
        ? 'split_workshop'
        : null;

    return {
      label,
      mode: scenario.mode,
      effectiveDailyRate,
      remainingQuantity,
      workingDaysNeeded: simulatedDays.length,
      projectedFinishDate,
      spillsIntoNextMonth: Boolean(
        projectedFinishDate && projectedFinishDate > monthEnd,
      ),
      spilloverMonthCount,
      exceedsPlanEndDate,
      exceedsProductDeadline,
      exceedsPoDeadline,
      capacityUtilizationPercent,
      feasibilityStatus,
      averageActualPerDay,
      averageCompletionPct,
      recommendation,
      simulatedDays,
    };
  }

  async redistribute(
    planId: string,
    dto: RedistributePlanDto,
    actor: RequestUser,
  ): Promise<RedistributePlanResponse> {
    const plan = await this.plansRepo.findOne({ where: { id: planId } });
    if (!plan) {
      throw new NotFoundException({
        code: ErrorCode.PRODUCTION_PLAN_NOT_FOUND,
        message: 'Không tìm thấy dòng kế hoạch sản xuất.',
      });
    }
    if (
      dto.rowVersion !== undefined &&
      Number(plan.rowVersion) !== dto.rowVersion
    ) {
      throw new ConflictException({
        code: ErrorCode.STALE_PLAN_VERSION,
        message: 'Dòng kế hoạch đã được người khác cập nhật. Vui lòng tải lại.',
      });
    }

    const todayVN = getTodayVN();
    const includeSundays = Boolean(dto.includeSundays);
    const allowSpillover = dto.allowSpillover ?? true;
    const overrideLocked = Boolean(dto.overrideLockedDays);
    const cleanupEmptySpillover = dto.cleanupEmptySpilloverMonths ?? true;

    const label = await this.plansService.buildPlanTargetLabel(plan);

    const txResult = await this.dataSource.transaction(async (manager) => {
      const planRepo = manager.getRepository(ProductionPlan);
      const dayRepo = manager.getRepository(ProductionPlanDay);
      const now = new Date();

      const existingDays = await dayRepo.find({
        where: { productionPlanId: plan.id },
      });
      const byDate = new Map(
        existingDays.map((d) => [toIsoDateString(d.planDate) ?? '', d]),
      );

      const totalActual = existingDays.reduce(
        (sum, d) => sum + d.actualQuantity,
        0,
      );
      const todayRow = byDate.get(todayVN);
      const defaultStart =
        (todayRow?.actualQuantity ?? 0) > 0 ||
        (!includeSundays && isSunday(todayVN))
          ? addCalendarDays(todayVN, 1)
          : todayVN;

      const monthStart = getMonthStartDate(plan.planYear, plan.planMonth);
      const monthEnd = getMonthEndDate(plan.planYear, plan.planMonth);
      let effectiveStart = dto.startDate ?? defaultStart;
      if (effectiveStart < monthStart) effectiveStart = monthStart;

      // Bảo vệ các ô đã khóa tay trong tương lai (trừ khi overrideLocked = true)
      let lockedFuturePlanned = 0;
      for (const row of existingDays) {
        const dStr = toIsoDateString(row.planDate) ?? '';
        if (dStr >= effectiveStart && row.isManualOverride && !overrideLocked) {
          lockedFuturePlanned += row.plannedQuantity;
        }
      }

      const rawRemaining =
        dto.targetRemainingQty !== undefined
          ? dto.targetRemainingQty
          : Math.max(0, plan.plannedQuantity - totalActual);
      let remaining = Math.max(0, rawRemaining - lockedFuturePlanned);

      const primaryWorkingDates =
        effectiveStart <= monthEnd
          ? listWorkingDaysInRange(effectiveStart, monthEnd, includeSundays)
          : [];

      const primaryChanges: EntityFieldChange[] = [];
      const primaryToSave: ProductionPlanDay[] = [];

      // Reset các ngày mở khóa >= effectiveStart trước khi rải lại
      for (const row of existingDays) {
        const dStr = toIsoDateString(row.planDate) ?? '';
        if (
          dStr >= effectiveStart &&
          (!row.isManualOverride || overrideLocked)
        ) {
          if (
            row.plannedQuantity !== 0 ||
            (overrideLocked && row.isManualOverride)
          ) {
            row.plannedQuantity = 0;
            if (overrideLocked) row.isManualOverride = false;
            primaryToSave.push(row);
          }
        }
      }

      let lastDateInPrimary: string | null = null;
      for (const dStr of primaryWorkingDates) {
        const existing = byDate.get(dStr);
        if (existing?.isManualOverride && !overrideLocked) continue;

        const qty = remaining > 0 ? Math.min(remaining, dto.dailyTarget) : 0;
        remaining -= qty;
        if (qty > 0) lastDateInPrimary = dStr;

        if (existing) {
          if (existing.plannedQuantity !== qty) {
            primaryChanges.push({
              fieldName: `${dStr}::plannedQuantityDay`,
              oldValue: existing.plannedQuantity,
              newValue: qty,
            });
            existing.plannedQuantity = qty;
            if (!primaryToSave.includes(existing)) primaryToSave.push(existing);
          }
        } else if (qty > 0) {
          primaryChanges.push({
            fieldName: `${dStr}::plannedQuantityDay`,
            oldValue: 0,
            newValue: qty,
          });
          const created = dayRepo.create({
            productionPlanId: plan.id,
            planDate: dStr,
            plannedQuantity: qty,
            actualQuantity: 0,
            isManualOverride: false,
          });
          byDate.set(dStr, created);
          primaryToSave.push(created);
        }
      }

      if (primaryToSave.length > 0) {
        await dayRepo.save(primaryToSave);
      }

      if (lastDateInPrimary) {
        const prevStart = toIsoDateString(plan.startDate);
        if (!prevStart || lastDateInPrimary >= prevStart) {
          plan.endDate = lastDateInPrimary;
        }
      }
      plan.rowVersion = Number(plan.rowVersion) + 1;
      plan.updatedBy = actor.id;
      plan.updatedAt = now;
      await planRepo.save(plan);

      await this.auditService.recordEntityChange(manager, {
        aggregateType: 'ProductionPlan',
        aggregateId: plan.id,
        actorId: actor.id,
        actorRole: actor.roleCode,
        targetLabel: label,
        eventType: AuditEventType.UPDATED,
        reason: `Tái phân bổ động với năng suất ${dto.dailyTarget} sp/ngày${allowSpillover ? ' (cho phép tràn tháng)' : ''}`,
        changes: primaryChanges,
      });

      const affectedSpilloverPlans: RedistributePlanResponse['affectedSpilloverPlans'] =
        [];
      const affectedPeriods: Array<{ year: number; month: number }> = [
        { year: plan.planYear, month: plan.planMonth },
      ];
      const affectedPlanIds: string[] = [plan.id];
      let monthlyWarning: MonthlyOverflowWarning | null = null;

      // Xử lý tràn tháng (Spillover tối đa 6 tháng, hỗ trợ vượt năm 12 -> 01)
      if (remaining > 0 && !allowSpillover) {
        monthlyWarning = {
          code: 'MONTHLY_OVERFLOW',
          unallocatedQuantity: remaining,
          message: `Còn dư ${remaining} sản phẩm không thể rải hết trong tháng ${String(plan.planMonth).padStart(2, '0')}/${plan.planYear} với mức ${dto.dailyTarget} sp/ngày. Hãy bật Tràn tháng hoặc tăng năng suất.`,
        };
      } else if (remaining > 0 && allowSpillover) {
        for (
          let step = 1;
          step <= MAX_SPILLOVER_MONTHS && remaining > 0;
          step++
        ) {
          const next = getNextYearMonth(plan.planYear, plan.planMonth, step);
          const nextStart = getMonthStartDate(next.year, next.month);
          const nextEnd = getMonthEndDate(next.year, next.month);
          const nextWorkingDates = listWorkingDaysInRange(
            nextStart,
            nextEnd,
            includeSundays,
          );

          let spillPlan = await planRepo.findOne({
            where: {
              productId: plan.productId,
              workshopId: plan.workshopId,
              planYear: next.year,
              planMonth: next.month,
            },
          });

          const isCreated = !spillPlan;
          let allocatedThisMonth = 0;
          const spillEntries: Array<{ planDate: string; qty: number }> = [];

          for (const dStr of nextWorkingDates) {
            if (remaining <= 0) break;
            const qty = Math.min(remaining, dto.dailyTarget);
            remaining -= qty;
            allocatedThisMonth += qty;
            spillEntries.push({ planDate: dStr, qty });
          }

          if (allocatedThisMonth === 0) break;

          const spillStartDate = spillEntries[0].planDate;
          const spillEndDate = spillEntries[spillEntries.length - 1].planDate;

          if (!spillPlan) {
            spillPlan = await planRepo.save(
              planRepo.create({
                productId: plan.productId,
                workshopId: plan.workshopId,
                planYear: next.year,
                planMonth: next.month,
                plannedQuantity: allocatedThisMonth,
                startDate: spillStartDate,
                endDate: spillEndDate,
                note: `Tràn tự động từ tháng ${String(plan.planMonth).padStart(2, '0')}/${plan.planYear}`,
                rowVersion: 1,
                createdBy: actor.id,
                updatedBy: actor.id,
                createdAt: now,
                updatedAt: now,
              }),
            );
          } else {
            spillPlan.plannedQuantity = Math.max(
              spillPlan.plannedQuantity,
              allocatedThisMonth,
            );
            spillPlan.startDate = spillStartDate;
            spillPlan.endDate = spillEndDate;
            spillPlan.rowVersion = Number(spillPlan.rowVersion) + 1;
            spillPlan.updatedBy = actor.id;
            spillPlan.updatedAt = now;
            await planRepo.save(spillPlan);
          }

          const existingSpillDays = await dayRepo.find({
            where: { productionPlanId: spillPlan.id },
          });
          const spillByDate = new Map(
            existingSpillDays.map((d) => [
              toIsoDateString(d.planDate) ?? '',
              d,
            ]),
          );
          const spillToSave: ProductionPlanDay[] = [];

          for (const entry of spillEntries) {
            const existing = spillByDate.get(entry.planDate);
            if (existing) {
              if (!existing.isManualOverride || overrideLocked) {
                existing.plannedQuantity = entry.qty;
                spillToSave.push(existing);
              }
            } else {
              spillToSave.push(
                dayRepo.create({
                  productionPlanId: spillPlan.id,
                  planDate: entry.planDate,
                  plannedQuantity: entry.qty,
                  actualQuantity: 0,
                  isManualOverride: false,
                }),
              );
            }
          }
          if (spillToSave.length > 0) await dayRepo.save(spillToSave);

          affectedSpilloverPlans.push({
            id: spillPlan.id,
            planYear: next.year,
            planMonth: next.month,
            action: isCreated ? 'created' : 'updated',
            plannedQuantity: spillPlan.plannedQuantity,
          });
          affectedPeriods.push({ year: next.year, month: next.month });
          affectedPlanIds.push(spillPlan.id);
        }

        if (remaining > 0) {
          monthlyWarning = {
            code: 'MONTHLY_OVERFLOW',
            unallocatedQuantity: remaining,
            message: `Đã tràn tối đa ${MAX_SPILLOVER_MONTHS} tháng nhưng vẫn còn dư ${remaining} sản phẩm. Hãy tăng năng suất/ngày hoặc chia sang xưởng khác.`,
          };
        }
      } else if (remaining === 0 && cleanupEmptySpillover) {
        // Dọn tháng tràn kế tiếp nếu không có actual và trước đó chỉ là tháng tràn tự động
        const next = getNextYearMonth(plan.planYear, plan.planMonth, 1);
        const nextPlan = await planRepo.findOne({
          where: {
            productId: plan.productId,
            workshopId: plan.workshopId,
            planYear: next.year,
            planMonth: next.month,
          },
        });
        if (nextPlan && nextPlan.note?.startsWith('Tràn tự động từ tháng')) {
          const nextDays = await dayRepo.find({
            where: { productionPlanId: nextPlan.id },
          });
          const nextActual = nextDays.reduce(
            (sum, d) => sum + d.actualQuantity,
            0,
          );
          if (nextActual === 0) {
            for (const nd of nextDays) nd.plannedQuantity = 0;
            if (nextDays.length > 0) await dayRepo.save(nextDays);
            nextPlan.plannedQuantity = 0;
            nextPlan.rowVersion = Number(nextPlan.rowVersion) + 1;
            nextPlan.updatedBy = actor.id;
            nextPlan.updatedAt = now;
            await planRepo.save(nextPlan);
            affectedSpilloverPlans.push({
              id: nextPlan.id,
              planYear: next.year,
              planMonth: next.month,
              action: 'cleared',
              plannedQuantity: 0,
            });
            affectedPeriods.push({ year: next.year, month: next.month });
            affectedPlanIds.push(nextPlan.id);
          }
        }
      }

      return {
        affectedSpilloverPlans,
        affectedPeriods,
        affectedPlanIds,
        monthlyWarning,
      };
    });

    await this.sseService.emitPlanEvent({
      event: 'plans:redistributed',
      workshopIds: [plan.workshopId],
      periods: txResult.affectedPeriods,
      planIds: txResult.affectedPlanIds,
      actorId: actor.id,
      timestamp: new Date().toISOString(),
    });

    const [primaryPlan] = await this.plansService.hydratePlansByIds(
      [plan.id],
      todayVN,
    );

    return {
      primaryPlan,
      affectedSpilloverPlans: txResult.affectedSpilloverPlans,
      monthlyWarning: txResult.monthlyWarning,
    };
  }
}
