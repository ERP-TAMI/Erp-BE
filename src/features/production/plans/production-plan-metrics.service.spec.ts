import {
  classifyDayHealth,
  classifyRateHealth,
  ProductionPlanMetricsService,
} from './production-plan-metrics.service';
import type { ProductionPlanView } from './production-plan.types';

describe('ProductionPlanMetricsService', () => {
  const service = new ProductionPlanMetricsService();

  describe('Traffic Light thresholds (2 màu: Xanh >= 100%, Đỏ < 100%)', () => {
    it('classifies exact boundary percentages accurately', () => {
      expect(classifyRateHealth(105, 105, 100)).toBe('green');
      expect(classifyRateHealth(100, 100, 100)).toBe('green');
      expect(classifyRateHealth(99.9, 99.9, 100)).toBe('red');
      expect(classifyRateHealth(85, 85, 100)).toBe('red');
      expect(classifyRateHealth(84.99, 84.99, 100)).toBe('red');
      expect(classifyRateHealth(0, 0, 100)).toBe('red');
      // Chạy ngoài kế hoạch (target = 0, actual > 0) -> Xanh
      expect(classifyRateHealth(null, 20, 0)).toBe('green');
      expect(classifyRateHealth(null, 0, 0)).toBe('neutral');
    });

    it('treats today with 0 actual as in_progress instead of false red, while past days with 0 actual are red', () => {
      expect(classifyDayHealth('2026-04-12', 40, 0, '2026-04-12')).toEqual({
        rate: 0,
        health: 'in_progress',
      });
      expect(classifyDayHealth('2026-04-11', 40, 0, '2026-04-12')).toEqual({
        rate: 0,
        health: 'red',
      });
      expect(classifyDayHealth('2026-04-13', 40, 0, '2026-04-12')).toEqual({
        rate: 0,
        health: 'neutral',
      });
    });
  });

  describe('Completion Feasibility (Khả năng hoàn thành mục tiêu ban đầu)', () => {
    it('computes at_risk (Vàng) accurately for the canonical 400-piece example', () => {
      // Planned = 400, targetEndDate = 2026-04-20, dailyCapacity = 50
      // Đã chạy 6 ngày (06..11/04), mỗi ngày 30 sp => 180 sp (avgDailyActual = 30)
      // Hôm nay 2026-04-12 (Chủ nhật) -> còn 6 ngày làm việc (13,14,15,16,17,18 + 20? Wait: 13,14,15,16,17,18,20 = 7? Let's check with 2026-04-12 = Sunday -> 13..18 (6) + 20 (1) = 7; use endDate = 2026-04-18 for exact 6 working days!)
      const result = service.computePlanMetrics(
        {
          planYear: 2026,
          planMonth: 4,
          plannedQuantity: 400,
          startDate: '2026-04-06',
          endDate: '2026-04-18',
          productDeadline: '2026-04-30',
          poDeadline: '2026-05-10',
          workshopDailyCapacity: 50,
          days: [
            {
              planDate: '2026-04-06',
              plannedQuantity: 35,
              actualQuantity: 30,
              isManualOverride: false,
            },
            {
              planDate: '2026-04-07',
              plannedQuantity: 35,
              actualQuantity: 30,
              isManualOverride: false,
            },
            {
              planDate: '2026-04-08',
              plannedQuantity: 35,
              actualQuantity: 30,
              isManualOverride: false,
            },
            {
              planDate: '2026-04-09',
              plannedQuantity: 35,
              actualQuantity: 30,
              isManualOverride: false,
            },
            {
              planDate: '2026-04-10',
              plannedQuantity: 30,
              actualQuantity: 30,
              isManualOverride: false,
            },
            {
              planDate: '2026-04-11',
              plannedQuantity: 30,
              actualQuantity: 30,
              isManualOverride: false,
            },
          ],
          productOverall: {
            orderQuantity: 900,
            totalPlannedAllPlans: 900,
            totalActualAllPlans: 180,
            orderCompletionRate: 20,
            planCount: 3,
          },
        },
        '2026-04-12',
      );

      expect(result.totalActualQuantity).toBe(180);
      expect(result.metrics.paceRateToDate).toBe(90);
      expect(result.metrics.paceHealth).toBe('red');
      expect(result.metrics.feasibility.avgDailyActual).toBe(30);
      expect(result.metrics.feasibility.remainingWorkingDays).toBe(6);
      expect(result.metrics.feasibility.projectedTotal).toBe(360);
      expect(result.metrics.feasibility.projectedCompletionRate).toBe(90);
      expect(result.metrics.feasibility.requiredDailyRate).toBe(37);
      expect(result.metrics.feasibility.status).toBe('at_risk');
      expect(result.metrics.feasibility.exceedsWorkshopCapacity).toBe(false);
      // Cần ceil(220/30) = 8 ngày làm việc từ 13/04 -> 13..18 (6 ngày) + 20, 21 (2 ngày) = 2026-04-21
      expect(result.metrics.feasibility.projectedFinishDate).toBe('2026-04-21');
      expect(result.metrics.feasibility.delayWorkingDays).toBe(2);
    });

    it('marks off_track (Đỏ) when required daily rate exceeds workshop capacity', () => {
      const result = service.computePlanMetrics(
        {
          planYear: 2026,
          planMonth: 4,
          plannedQuantity: 500,
          startDate: '2026-04-06',
          endDate: '2026-04-16',
          productDeadline: '2026-04-16',
          poDeadline: '2026-04-20',
          workshopDailyCapacity: 50,
          days: [
            {
              planDate: '2026-04-06',
              plannedQuantity: 50,
              actualQuantity: 20,
              isManualOverride: false,
            },
            {
              planDate: '2026-04-07',
              plannedQuantity: 50,
              actualQuantity: 20,
              isManualOverride: false,
            },
          ],
          productOverall: {
            orderQuantity: 500,
            totalPlannedAllPlans: 500,
            totalActualAllPlans: 40,
            orderCompletionRate: 8,
            planCount: 1,
          },
        },
        '2026-04-12',
      );

      expect(result.metrics.feasibility.status).toBe('off_track');
      expect(result.metrics.feasibility.exceedsWorkshopCapacity).toBe(true);
    });
  });

  describe('Summary KPI deduplication (case 900 sp across 2 workshops)', () => {
    it('does not double-count orderQuantity when one product runs on multiple workshops', () => {
      const basePlan = (
        id: string,
        workshopId: string,
        plannedQuantity: number,
        actual: number,
      ): ProductionPlanView => ({
        id,
        rowVersion: 1,
        productId: 'prod-900',
        purchaseOrderId: 'po-1',
        poCode: 'PO-2026-001',
        customerPoCode: null,
        customerName: 'Khách A',
        poStatus: 'in_progress',
        poDeadline: null,
        productCode: 'A01',
        productName: 'Áo thun',
        category: null,
        productStatus: 'draft',
        productDeadline: null,
        workshopId,
        workshopCode: workshopId,
        workshopName: workshopId,
        workshopDailyCapacity: 100,
        workshopStatus: 'active',
        planYear: 2026,
        planMonth: 4,
        orderQuantity: 900,
        totalAllocatedAcrossPlans: 700,
        unallocatedOrderQuantity: 200,
        plannedQuantity,
        scheduledQuantity: plannedQuantity,
        scheduleVariance: 0,
        totalActualQuantity: actual,
        daysWithActualCount: 1,
        startDate: '2026-04-01',
        endDate: '2026-04-30',
        note: null,
        actualUnlockUntil: null,
        isPastActualUnlockedForStaff: false,
        warnings: [],
        days: [
          {
            planDate: '2026-04-10',
            plannedQuantity: 80,
            actualQuantity: actual,
            isManualOverride: false,
            rate: 100,
            health: 'green',
          },
        ],
        metrics: {
          completionRateVsInitialPlan: 50,
          completionHealth: 'red',
          cumulativePlannedToDate: 80,
          cumulativeActualToDate: actual,
          paceRateToDate: 100,
          paceHealth: 'green',
          feasibility: {
            status: 'on_track',
            remainingToInitialPlan: plannedQuantity - actual,
            remainingWorkingDays: 10,
            activeProductionDays: 1,
            avgDailyActual: actual,
            requiredDailyRate: 30,
            projectedTotal: plannedQuantity,
            projectedCompletionRate: 100,
            projectedFinishDate: '2026-04-20',
            targetEndDate: '2026-04-30',
            delayWorkingDays: 0,
            exceedsWorkshopCapacity: false,
            exceedsProductDeadline: false,
            exceedsPoDeadline: false,
            summaryText: 'OK',
          },
          productOverall: {
            orderQuantity: 900,
            totalPlannedAllPlans: 700,
            totalActualAllPlans: 160,
            orderCompletionRate: 17.78,
            planCount: 2,
          },
        },
      });

      const summary = service.computeSummaryKpi([
        basePlan('p1', 'ws-A', 400, 80),
        basePlan('p2', 'ws-B', 300, 80),
      ]);

      expect(summary.uniqueProductCount).toBe(1);
      expect(summary.totalUniqueOrderQuantity).toBe(900);
      expect(summary.totalPlannedQuantity).toBe(700);
      expect(summary.totalActualQuantity).toBe(160);
    });
  });
});
