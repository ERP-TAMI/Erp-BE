export type HealthStatus =
  'green' | 'yellow' | 'red' | 'in_progress' | 'neutral';

export type FeasibilityStatus =
  'completed' | 'on_track' | 'at_risk' | 'off_track' | 'not_started';

export type PlanViewMode = '1m' | '3m' | 'quarter' | '12m';

export type DistributionMode = 'EVEN' | 'MAX_CAPACITY' | 'RAMP_UP';

export type ForecastMode =
  | 'BY_DAILY_RATE'
  | 'BY_END_DATE'
  | 'BY_WORKERS'
  | 'BY_OVERTIME'
  | 'BY_AVERAGE_ACTUAL';

export type WorkshopAccessScope =
  { mode: 'ALL' } | { mode: 'SCOPED'; workshopIds: string[] };

export type ProductionPlanCapabilities = {
  canView: boolean;
  canManagePlans: boolean;
  canDeletePlans: boolean;
  canUpdateActuals: boolean;
  canManageAssignments: boolean;
  canExport: boolean;
  canImport: boolean;
  canEditFutureActuals: boolean;
  canEditPastActuals: boolean;
};

export type PlanDayView = {
  planDate: string;
  plannedQuantity: number;
  actualQuantity: number;
  isManualOverride: boolean;
  rate: number | null;
  health: HealthStatus;
};

export type PlanFeasibilityView = {
  status: FeasibilityStatus;
  remainingToInitialPlan: number;
  remainingWorkingDays: number;
  activeProductionDays: number;
  avgDailyActual: number | null;
  requiredDailyRate: number | null;
  projectedTotal: number;
  projectedCompletionRate: number | null;
  projectedFinishDate: string | null;
  targetEndDate: string | null;
  delayWorkingDays: number;
  exceedsWorkshopCapacity: boolean;
  exceedsProductDeadline: boolean;
  exceedsPoDeadline: boolean;
  summaryText: string;
};

export type ProductOverallView = {
  orderQuantity: number;
  totalPlannedAllPlans: number;
  totalActualAllPlans: number;
  orderCompletionRate: number | null;
  planCount: number;
};

export type PlanMetricsView = {
  completionRateVsInitialPlan: number | null;
  completionHealth: HealthStatus;
  cumulativePlannedToDate: number;
  cumulativeActualToDate: number;
  paceRateToDate: number | null;
  paceHealth: HealthStatus;
  feasibility: PlanFeasibilityView;
  productOverall: ProductOverallView;
};

export type ProductionPlanView = {
  id: string;
  rowVersion: number;
  productId: string;
  purchaseOrderId: string;
  poCode: string;
  customerPoCode: string | null;
  customerName: string;
  poStatus: string;
  poDeadline: string | null;
  productCode: string;
  productName: string;
  category: string | null;
  productStatus: string;
  productDeadline: string | null;
  workshopId: string;
  workshopCode: string;
  workshopName: string;
  workshopDailyCapacity: number;
  workshopStatus: string;
  planYear: number;
  planMonth: number;
  orderQuantity: number;
  totalAllocatedAcrossPlans: number;
  unallocatedOrderQuantity: number;
  plannedQuantity: number;
  scheduledQuantity: number;
  scheduleVariance: number;
  totalActualQuantity: number;
  daysWithActualCount: number;
  startDate: string | null;
  endDate: string | null;
  note: string | null;
  actualUnlockUntil: string | null;
  isPastActualUnlockedForStaff: boolean;
  metrics: PlanMetricsView;
  warnings: string[];
  days: PlanDayView[];
};

export type WorkshopDailyLoadEntry = {
  totalPlanned: number;
  totalActual: number;
  isOverCapacity: boolean;
};

export type WorkshopDailyLoadMap = Record<
  string,
  {
    dailyCapacity: number;
    byDate: Record<string, WorkshopDailyLoadEntry>;
  }
>;

export type ProductionPlansSummaryView = {
  planCount: number;
  uniqueProductCount: number;
  totalUniqueOrderQuantity: number;
  totalPlannedQuantity: number;
  totalScheduledQuantity: number;
  totalActualQuantity: number;
  overallCompletionRate: number | null;
  overallPaceRate: number | null;
  overallPaceHealth: HealthStatus;
  healthCounts: {
    green: number;
    yellow: number;
    red: number;
    neutral: number;
  };
  feasibilityCounts: {
    completed: number;
    on_track: number;
    at_risk: number;
    off_track: number;
    not_started: number;
  };
  workshopDailyLoad: WorkshopDailyLoadMap;
};

export type PlanPeriodDescriptor = {
  year: number;
  month: number;
  daysInMonth: number;
};

export type ProductionPlansListResponse = {
  meta: {
    todayVN: string;
    yesterdayVN: string;
    viewMode: PlanViewMode;
    periods: PlanPeriodDescriptor[];
    scopeMode: 'ALL' | 'SCOPED';
    hasAssignedWorkshops: boolean;
    availableCategories: string[];
  };
  summary: ProductionPlansSummaryView;
  items: ProductionPlanView[];
};

export type ProductionPlanSseEventType =
  | 'plans:created'
  | 'plans:updated'
  | 'plans:actuals_updated'
  | 'plans:deleted'
  | 'plans:redistributed'
  | 'plans:transferred'
  | 'plans:imported'
  | 'scope:updated';

export type ProductionPlanSsePayload = {
  event: ProductionPlanSseEventType;
  workshopIds: string[];
  periods: Array<{ year: number; month: number }>;
  planIds: string[];
  actorId: string;
  targetUserId?: string;
  timestamp: string;
};

export type MonthlyOverflowWarning = {
  code: 'MONTHLY_OVERFLOW';
  unallocatedQuantity: number;
  message: string;
};
