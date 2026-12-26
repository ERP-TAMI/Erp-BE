import { Injectable } from '@nestjs/common';
import {
  addCalendarDays,
  advanceWorkingDays,
  countWorkingDaysInRange,
  getLastWorkingDayOfMonth,
  isSunday,
} from './production-plan-date.util';
import type {
  FeasibilityStatus,
  HealthStatus,
  PlanDayView,
  PlanFeasibilityView,
  PlanMetricsView,
  ProductionPlanView,
  ProductionPlansSummaryView,
  ProductOverallView,
  WorkshopDailyLoadMap,
} from './production-plan.types';

export const HEALTH_YELLOW_MIN_RATE = 85;
export const HEALTH_GREEN_MIN_RATE = 100;

export function roundRate(value: number): number {
  return Math.round(value * 100) / 100;
}

export function classifyRateHealth(
  rate: number | null,
  actual: number,
  target: number,
): HealthStatus {
  if (target <= 0) {
    return actual > 0 ? 'green' : 'neutral';
  }
  if (rate === null) return 'neutral';
  if (rate >= HEALTH_GREEN_MIN_RATE) return 'green';
  return 'red';
}

export function classifyDayHealth(
  planDate: string,
  plannedQuantity: number,
  actualQuantity: number,
  todayVN: string,
): { rate: number | null; health: HealthStatus } {
  const rate =
    plannedQuantity > 0
      ? roundRate((actualQuantity / plannedQuantity) * 100)
      : null;

  if (plannedQuantity === 0 && actualQuantity === 0) {
    return { rate: null, health: 'neutral' };
  }

  if (planDate > todayVN) {
    if (actualQuantity === 0) {
      return { rate, health: 'neutral' };
    }
    return {
      rate,
      health: classifyRateHealth(rate, actualQuantity, plannedQuantity),
    };
  }

  if (planDate === todayVN && actualQuantity === 0 && plannedQuantity > 0) {
    return { rate: 0, health: 'in_progress' };
  }

  return {
    rate,
    health: classifyRateHealth(rate, actualQuantity, plannedQuantity),
  };
}

export type RawPlanMetricInput = {
  planYear: number;
  planMonth: number;
  plannedQuantity: number;
  startDate: string | null;
  endDate: string | null;
  productDeadline: string | null;
  poDeadline: string | null;
  workshopDailyCapacity: number;
  days: Array<{
    planDate: string;
    plannedQuantity: number;
    actualQuantity: number;
    isManualOverride: boolean;
  }>;
  productOverall: ProductOverallView;
};

@Injectable()
export class ProductionPlanMetricsService {
  buildDayViews(
    days: RawPlanMetricInput['days'],
    todayVN: string,
  ): PlanDayView[] {
    return [...days]
      .sort((a, b) =>
        a.planDate < b.planDate ? -1 : a.planDate > b.planDate ? 1 : 0,
      )
      .map((day) => {
        const { rate, health } = classifyDayHealth(
          day.planDate,
          day.plannedQuantity,
          day.actualQuantity,
          todayVN,
        );
        return {
          planDate: day.planDate,
          plannedQuantity: day.plannedQuantity,
          actualQuantity: day.actualQuantity,
          isManualOverride: day.isManualOverride,
          rate,
          health,
        };
      });
  }

  computePlanMetrics(
    input: RawPlanMetricInput,
    todayVN: string,
  ): {
    days: PlanDayView[];
    scheduledQuantity: number;
    scheduleVariance: number;
    totalActualQuantity: number;
    daysWithActualCount: number;
    metrics: PlanMetricsView;
  } {
    const days = this.buildDayViews(input.days, todayVN);
    const scheduledQuantity = days.reduce(
      (sum, day) => sum + day.plannedQuantity,
      0,
    );
    const totalActualQuantity = days.reduce(
      (sum, day) => sum + day.actualQuantity,
      0,
    );
    const daysWithActualCount = days.filter(
      (day) => day.actualQuantity > 0,
    ).length;
    const scheduleVariance = scheduledQuantity - input.plannedQuantity;

    // Cấp 2a: % hoàn thành tổng so với kế hoạch ban đầu
    const completionRateVsInitialPlan =
      input.plannedQuantity > 0
        ? roundRate((totalActualQuantity / input.plannedQuantity) * 100)
        : null;
    const completionHealth = classifyRateHealth(
      completionRateVsInitialPlan,
      totalActualQuantity,
      input.plannedQuantity,
    );

    // Cấp 2b: Tiến độ lũy kế đến hiện tại (Pace to date)
    const todayEntry = days.find((d) => d.planDate === todayVN);
    const hasTodayActual = (todayEntry?.actualQuantity ?? 0) > 0;
    const cutoffDate = hasTodayActual ? todayVN : addCalendarDays(todayVN, -1);

    const cumulativePlannedToDate = days
      .filter((d) => d.planDate <= cutoffDate)
      .reduce((sum, d) => sum + d.plannedQuantity, 0);
    const cumulativeActualToDate = days
      .filter((d) => d.planDate <= cutoffDate)
      .reduce((sum, d) => sum + d.actualQuantity, 0);

    let paceRateToDate: number | null = null;
    let paceHealth: HealthStatus = 'neutral';
    if (cumulativePlannedToDate > 0) {
      paceRateToDate = roundRate(
        (cumulativeActualToDate / cumulativePlannedToDate) * 100,
      );
      paceHealth = classifyRateHealth(
        paceRateToDate,
        cumulativeActualToDate,
        cumulativePlannedToDate,
      );
    } else if (totalActualQuantity > 0) {
      paceRateToDate = completionRateVsInitialPlan;
      paceHealth =
        input.plannedQuantity > 0
          ? classifyRateHealth(
              completionRateVsInitialPlan,
              totalActualQuantity,
              input.plannedQuantity,
            )
          : 'green';
    }

    // Cấp 4: Khả năng hoàn thành mục tiêu ban đầu (Completion Feasibility)
    const feasibility = this.computeFeasibility(
      input,
      days,
      totalActualQuantity,
      hasTodayActual,
      todayVN,
    );

    return {
      days,
      scheduledQuantity,
      scheduleVariance,
      totalActualQuantity,
      daysWithActualCount,
      metrics: {
        completionRateVsInitialPlan,
        completionHealth,
        cumulativePlannedToDate,
        cumulativeActualToDate,
        paceRateToDate,
        paceHealth,
        feasibility,
        productOverall: input.productOverall,
      },
    };
  }

  private computeFeasibility(
    input: RawPlanMetricInput,
    days: PlanDayView[],
    totalActualQuantity: number,
    hasTodayActual: boolean,
    todayVN: string,
  ): PlanFeasibilityView {
    const remainingToInitialPlan = Math.max(
      0,
      input.plannedQuantity - totalActualQuantity,
    );

    const lastPlannedDay =
      [...days].reverse().find((d) => d.plannedQuantity > 0)?.planDate ?? null;
    const targetEndDate =
      lastPlannedDay &&
      lastPlannedDay > todayVN &&
      (!input.endDate || lastPlannedDay < input.endDate)
        ? lastPlannedDay
        : (input.endDate ??
          lastPlannedDay ??
          getLastWorkingDayOfMonth(input.planYear, input.planMonth));

    const effectiveStart =
      hasTodayActual || isSunday(todayVN)
        ? addCalendarDays(todayVN, 1)
        : todayVN;

    const remainingWorkingDays =
      effectiveStart <= targetEndDate
        ? countWorkingDaysInRange(effectiveStart, targetEndDate, false)
        : 0;

    const activeProductionDays = days.filter(
      (d) => d.planDate <= todayVN && d.actualQuantity > 0,
    ).length;

    const avgDailyActual =
      activeProductionDays > 0
        ? roundRate(totalActualQuantity / activeProductionDays)
        : null;

    const requiredDailyRate =
      remainingToInitialPlan === 0
        ? 0
        : remainingWorkingDays > 0
          ? Math.ceil(remainingToInitialPlan / remainingWorkingDays)
          : null;

    const exceedsWorkshopCapacity =
      input.workshopDailyCapacity > 0 &&
      requiredDailyRate !== null &&
      requiredDailyRate > input.workshopDailyCapacity;

    // Đã hoàn thành mục tiêu ban đầu
    if (input.plannedQuantity > 0 && remainingToInitialPlan === 0) {
      const rate = roundRate(
        (totalActualQuantity / input.plannedQuantity) * 100,
      );
      const lastActualDate =
        [...days].reverse().find((d) => d.actualQuantity > 0)?.planDate ??
        todayVN;
      return {
        status: 'completed',
        remainingToInitialPlan: 0,
        remainingWorkingDays,
        activeProductionDays,
        avgDailyActual,
        requiredDailyRate: 0,
        projectedTotal: totalActualQuantity,
        projectedCompletionRate: rate,
        projectedFinishDate: lastActualDate,
        targetEndDate,
        delayWorkingDays: 0,
        exceedsWorkshopCapacity: false,
        exceedsProductDeadline: false,
        exceedsPoDeadline: false,
        summaryText: `Đã hoàn thành mục tiêu ban đầu (${totalActualQuantity}/${input.plannedQuantity} sp = ${rate}%).`,
      };
    }

    // Chưa tới ngày bắt đầu và chưa có thực tế
    const firstPlannedDay =
      days.find((d) => d.plannedQuantity > 0)?.planDate ?? null;
    const effectivePlanStart = input.startDate ?? firstPlannedDay;
    const remainingScheduled = days
      .filter((d) => d.planDate >= effectiveStart)
      .reduce((sum, d) => sum + d.plannedQuantity, 0);

    const projectedTotal =
      avgDailyActual !== null
        ? totalActualQuantity +
          Math.round(avgDailyActual * remainingWorkingDays)
        : totalActualQuantity + remainingScheduled;

    const projectedCompletionRate =
      input.plannedQuantity > 0
        ? roundRate((projectedTotal / input.plannedQuantity) * 100)
        : null;

    let projectedFinishDate: string | null = null;
    if (avgDailyActual !== null && avgDailyActual > 0) {
      const extraWorkingDaysNeeded = Math.ceil(
        remainingToInitialPlan / avgDailyActual,
      );
      projectedFinishDate = advanceWorkingDays(
        effectiveStart,
        extraWorkingDaysNeeded,
        false,
      );
    } else if (remainingScheduled >= remainingToInitialPlan && lastPlannedDay) {
      projectedFinishDate = lastPlannedDay;
    }

    const delayWorkingDays =
      projectedFinishDate && projectedFinishDate > targetEndDate
        ? countWorkingDaysInRange(
            addCalendarDays(targetEndDate, 1),
            projectedFinishDate,
            false,
          )
        : 0;

    const exceedsProductDeadline = Boolean(
      input.productDeadline &&
      projectedFinishDate &&
      projectedFinishDate > input.productDeadline,
    );
    const exceedsPoDeadline = Boolean(
      input.poDeadline &&
      projectedFinishDate &&
      projectedFinishDate > input.poDeadline,
    );

    if (
      activeProductionDays === 0 &&
      effectivePlanStart &&
      effectivePlanStart > todayVN &&
      (projectedCompletionRate === null ||
        projectedCompletionRate >= HEALTH_YELLOW_MIN_RATE)
    ) {
      return {
        status: 'not_started',
        remainingToInitialPlan,
        remainingWorkingDays,
        activeProductionDays: 0,
        avgDailyActual: null,
        requiredDailyRate,
        projectedTotal,
        projectedCompletionRate,
        projectedFinishDate,
        targetEndDate,
        delayWorkingDays,
        exceedsWorkshopCapacity,
        exceedsProductDeadline,
        exceedsPoDeadline,
        summaryText: `Chưa bắt đầu chạy (dự kiến khởi chạy ngày ${effectivePlanStart}).`,
      };
    }

    let status: FeasibilityStatus;
    let summaryText: string;

    if (input.plannedQuantity === 0) {
      status = 'not_started';
      summaryText = 'Chưa thiết lập mục tiêu ban đầu.';
    } else if (
      (remainingWorkingDays === 0 && remainingToInitialPlan > 0) ||
      (projectedCompletionRate !== null &&
        projectedCompletionRate < HEALTH_YELLOW_MIN_RATE) ||
      exceedsWorkshopCapacity
    ) {
      status = 'off_track';
      const deficit = Math.max(0, input.plannedQuantity - projectedTotal);
      const reasons: string[] = [];
      if (remainingWorkingDays === 0) {
        reasons.push(`đã hết ngày làm việc đến ${targetEndDate}`);
      } else if (exceedsWorkshopCapacity && requiredDailyRate !== null) {
        reasons.push(
          `cần ${requiredDailyRate} sp/ngày vượt công suất xưởng (${input.workshopDailyCapacity} sp/ngày)`,
        );
      } else {
        reasons.push(
          `dự kiến đạt ${projectedTotal}/${input.plannedQuantity} sp (${projectedCompletionRate ?? 0}%, thiếu ${deficit} sp)`,
        );
      }
      if (delayWorkingDays > 0) {
        reasons.push(`trễ khoảng ${delayWorkingDays} ngày làm việc`);
      }
      summaryText = `Không kịp mục tiêu ban đầu: ${reasons.join('; ')}.`;
    } else if (
      projectedCompletionRate !== null &&
      projectedCompletionRate < HEALTH_GREEN_MIN_RATE
    ) {
      status = 'at_risk';
      summaryText = `Sấp xỉ mục tiêu ban đầu (dự kiến ${projectedTotal}/${input.plannedQuantity} sp = ${projectedCompletionRate}%). Cần nâng lên ${requiredDailyRate ?? 0} sp/ngày trong ${remainingWorkingDays} ngày làm việc còn lại.`;
    } else {
      status = 'on_track';
      summaryText = `Dự kiến kịp / vượt mục tiêu ban đầu (${projectedTotal}/${input.plannedQuantity} sp = ${projectedCompletionRate ?? 100}%).`;
    }

    return {
      status,
      remainingToInitialPlan,
      remainingWorkingDays,
      activeProductionDays,
      avgDailyActual,
      requiredDailyRate,
      projectedTotal,
      projectedCompletionRate,
      projectedFinishDate,
      targetEndDate,
      delayWorkingDays,
      exceedsWorkshopCapacity,
      exceedsProductDeadline,
      exceedsPoDeadline,
      summaryText,
    };
  }

  computeSummaryKpi(items: ProductionPlanView[]): ProductionPlansSummaryView {
    const uniqueOrderByProduct = new Map<string, number>();
    let totalPlannedQuantity = 0;
    let totalScheduledQuantity = 0;
    let totalActualQuantity = 0;
    let totalCumPlanned = 0;
    let totalCumActual = 0;

    const healthCounts = { green: 0, yellow: 0, red: 0, neutral: 0 };
    const feasibilityCounts = {
      completed: 0,
      on_track: 0,
      at_risk: 0,
      off_track: 0,
      not_started: 0,
    };

    const workshopDailyLoad: WorkshopDailyLoadMap = {};

    for (const item of items) {
      if (!uniqueOrderByProduct.has(item.productId)) {
        uniqueOrderByProduct.set(item.productId, item.orderQuantity);
      }
      totalPlannedQuantity += item.plannedQuantity;
      totalScheduledQuantity += item.scheduledQuantity;
      totalActualQuantity += item.totalActualQuantity;
      totalCumPlanned += item.metrics.cumulativePlannedToDate;
      totalCumActual += item.metrics.cumulativeActualToDate;

      const paceHealth = item.metrics.paceHealth;
      if (paceHealth === 'green') healthCounts.green += 1;
      else if (paceHealth === 'yellow') healthCounts.yellow += 1;
      else if (paceHealth === 'red') healthCounts.red += 1;
      else healthCounts.neutral += 1;

      feasibilityCounts[item.metrics.feasibility.status] += 1;

      if (!workshopDailyLoad[item.workshopId]) {
        workshopDailyLoad[item.workshopId] = {
          dailyCapacity: item.workshopDailyCapacity,
          byDate: {},
        };
      }
      const wsLoad = workshopDailyLoad[item.workshopId];
      for (const day of item.days) {
        const existing = wsLoad.byDate[day.planDate] ?? {
          totalPlanned: 0,
          totalActual: 0,
          isOverCapacity: false,
        };
        existing.totalPlanned += day.plannedQuantity;
        existing.totalActual += day.actualQuantity;
        existing.isOverCapacity =
          wsLoad.dailyCapacity > 0 &&
          existing.totalPlanned > wsLoad.dailyCapacity;
        wsLoad.byDate[day.planDate] = existing;
      }
    }

    let totalUniqueOrderQuantity = 0;
    for (const qty of uniqueOrderByProduct.values()) {
      totalUniqueOrderQuantity += qty;
    }

    const overallCompletionRate =
      totalPlannedQuantity > 0
        ? roundRate((totalActualQuantity / totalPlannedQuantity) * 100)
        : null;
    const overallPaceRate =
      totalCumPlanned > 0
        ? roundRate((totalCumActual / totalCumPlanned) * 100)
        : overallCompletionRate;
    const overallPaceHealth = classifyRateHealth(
      overallPaceRate,
      totalCumPlanned > 0 ? totalCumActual : totalActualQuantity,
      totalCumPlanned > 0 ? totalCumPlanned : totalPlannedQuantity,
    );

    return {
      planCount: items.length,
      uniqueProductCount: uniqueOrderByProduct.size,
      totalUniqueOrderQuantity,
      totalPlannedQuantity,
      totalScheduledQuantity,
      totalActualQuantity,
      overallCompletionRate,
      overallPaceRate,
      overallPaceHealth,
      healthCounts,
      feasibilityCounts,
      workshopDailyLoad,
    };
  }
}
