import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import {
  AuditEventType,
  PoStatus,
  ProductStatus,
  RecordStatus,
} from '../../../common/enums/database.enums';
import { ErrorCode } from '../../../common/enums/error-code.enum';
import { AuditService } from '../../audit/audit.service';
import { EntityFieldChange } from '../../audit/entity-diff.util';
import { RequestUser } from '../../auth/jwt-payload.type';
import { Workshop } from '../../master-data/entities/Workshop.entity';
import { PurchaseOrder } from '../../purchase-orders/entities/PurchaseOrder.entity';
import { PurchaseOrderProduct } from '../../purchase-orders/entities/PurchaseOrderProduct.entity';
import { PurchaseOrderProductColor } from '../../purchase-orders/entities/PurchaseOrderProductColor.entity';
import { PurchaseOrderProductColorSize } from '../../purchase-orders/entities/PurchaseOrderProductColorSize.entity';
import { ProductionPlan } from '../entities/ProductionPlan.entity';
import { ProductionPlanDay } from '../entities/ProductionPlanDay.entity';
import {
  BatchProductionPlansDto,
  CreateProductionPlanDto,
  PlanDayInputDto,
  QueryEligiblePoProductsDto,
  QueryProductionPlansDto,
  QueryScopedWorkshopsDto,
  ToggleActualUnlockDto,
  UpdatePlanActualsDto,
  UpdatePlanDaysDto,
  UpdateProductionPlanDto,
} from './dto';
import {
  addCalendarDays,
  computePeriods,
  getMonthEndDate,
  getMonthStartDate,
  getTodayVN,
  isDateInYearMonth,
  isValidIsoDate,
  parseIsoDateParts,
  toIsoDateString,
} from './production-plan-date.util';
import { generateDistributedDaysInRange } from './production-plan-distribution.util';
import { ProductionPlanMetricsService } from './production-plan-metrics.service';
import { ProductionPlansPolicy } from './production-plans.policy';
import { ProductionPlansSseService } from './production-plans-sse.service';
import type {
  ProductionPlanCapabilities,
  ProductionPlanView,
  ProductionPlansListResponse,
  ProductOverallView,
} from './production-plan.types';

export type MyScopeResponse = {
  todayVN: string;
  yesterdayVN: string;
  roleCode: string;
  scopeMode: 'ALL' | 'SCOPED';
  assignedWorkshops: Array<{
    id: string;
    workshopCode: string;
    name: string;
    dailyCapacity: number;
    status: string;
  }>;
  totalSystemActiveWorkshops: number;
  capabilities: ProductionPlanCapabilities;
};

export type ScopedWorkshopItem = {
  id: string;
  workshopCode: string;
  name: string;
  manager: string | null;
  dailyCapacity: number;
  status: string;
  periodStats: {
    planCount: number;
    totalPlannedQuantity: number;
    totalActualQuantity: number;
    peakDailyPlanned: number;
  };
};

export type EligiblePoProductItem = {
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
  orderQuantity: number;
  colorSummary: Array<{
    colorName: string;
    totalQuantity: number;
    sizes: Array<{ sizeLabel: string; quantity: number }>;
  }>;
  totalAllocatedAcrossPlans: number;
  unallocatedOrderQuantity: number;
  existingPlans: Array<{
    planId: string;
    workshopId: string;
    workshopName: string;
    planYear: number;
    planMonth: number;
    plannedQuantity: number;
  }>;
};

export type EligiblePoProductsResponse = {
  items: EligiblePoProductItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
};

export type ProductionPlanDetailResponse = ProductionPlanView & {
  siblingPlans: Array<{
    id: string;
    workshopId: string;
    workshopCode: string;
    workshopName: string;
    planYear: number;
    planMonth: number;
    plannedQuantity: number;
    totalActualQuantity: number;
  }>;
};

export type DeletePlanResponse = {
  deletedId: string;
  hadActualProduction: boolean;
  deletedActualTotal: number;
};

@Injectable()
export class ProductionPlansService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(ProductionPlan)
    private readonly plansRepo: Repository<ProductionPlan>,
    @InjectRepository(ProductionPlanDay)
    private readonly daysRepo: Repository<ProductionPlanDay>,
    @InjectRepository(PurchaseOrder)
    private readonly poRepo: Repository<PurchaseOrder>,
    @InjectRepository(PurchaseOrderProduct)
    private readonly poProductsRepo: Repository<PurchaseOrderProduct>,
    @InjectRepository(PurchaseOrderProductColor)
    private readonly colorsRepo: Repository<PurchaseOrderProductColor>,
    @InjectRepository(PurchaseOrderProductColorSize)
    private readonly colorSizesRepo: Repository<PurchaseOrderProductColorSize>,
    @InjectRepository(Workshop)
    private readonly workshopsRepo: Repository<Workshop>,
    private readonly policy: ProductionPlansPolicy,
    private readonly metricsService: ProductionPlanMetricsService,
    private readonly auditService: AuditService,
    private readonly sseService: ProductionPlansSseService,
  ) {}

  async getMyScope(user: RequestUser): Promise<MyScopeResponse> {
    const todayVN = getTodayVN();
    const scope = await this.policy.resolveWorkshopScope(user);
    const totalSystemActiveWorkshops = await this.workshopsRepo.count({
      where: { status: RecordStatus.ACTIVE },
    });

    let assignedWorkshops: MyScopeResponse['assignedWorkshops'] = [];
    if (scope.mode === 'SCOPED') {
      if (scope.workshopIds.length > 0) {
        const rows = await this.workshopsRepo.find({
          where: { id: In(scope.workshopIds) },
          order: { workshopCode: 'ASC', name: 'ASC' },
        });
        assignedWorkshops = rows.map((ws) => ({
          id: ws.id,
          workshopCode: ws.workshopCode,
          name: ws.name,
          dailyCapacity: ws.dailyCapacity,
          status: ws.status,
        }));
      }
    } else {
      const rows = await this.workshopsRepo.find({
        where: { status: RecordStatus.ACTIVE },
        order: { workshopCode: 'ASC', name: 'ASC' },
      });
      assignedWorkshops = rows.map((ws) => ({
        id: ws.id,
        workshopCode: ws.workshopCode,
        name: ws.name,
        dailyCapacity: ws.dailyCapacity,
        status: ws.status,
      }));
    }

    return {
      todayVN,
      yesterdayVN: addCalendarDays(todayVN, -1),
      roleCode: user.roleCode,
      scopeMode: scope.mode,
      assignedWorkshops,
      totalSystemActiveWorkshops,
      capabilities: this.policy.getCapabilities(user),
    };
  }

  async listScopedWorkshops(
    user: RequestUser,
    query: QueryScopedWorkshopsDto,
  ): Promise<{ items: ScopedWorkshopItem[] }> {
    const scope = await this.policy.resolveWorkshopScope(user);
    if (scope.mode === 'SCOPED' && scope.workshopIds.length === 0) {
      return { items: [] };
    }

    const qb = this.workshopsRepo
      .createQueryBuilder('ws')
      .orderBy('ws.workshopCode', 'ASC')
      .addOrderBy('ws.name', 'ASC');

    if (!query.includeInactive) {
      qb.andWhere('ws.status = :status', { status: RecordStatus.ACTIVE });
    }
    if (scope.mode === 'SCOPED') {
      qb.andWhere('ws.id IN (:...wsIds)', { wsIds: scope.workshopIds });
    }

    const workshops = await qb.getMany();
    if (workshops.length === 0) return { items: [] };

    const todayParts = parseIsoDateParts(getTodayVN());
    const year = query.year ?? todayParts.year;
    const month = query.month ?? todayParts.month;

    const wsIds = workshops.map((w) => w.id);
    const periodPlans = await this.plansRepo.find({
      where: {
        workshopId: In(wsIds),
        planYear: year,
        planMonth: month,
      },
    });

    const planIds = periodPlans.map((p) => p.id);
    const periodDays =
      planIds.length === 0
        ? []
        : await this.daysRepo.find({
            where: { productionPlanId: In(planIds) },
          });

    const planToWorkshop = new Map(
      periodPlans.map((p) => [p.id, p.workshopId]),
    );
    const statsByWs = new Map<
      string,
      {
        planCount: number;
        totalPlannedQuantity: number;
        totalActualQuantity: number;
        dailyPlannedMap: Map<string, number>;
      }
    >();

    for (const plan of periodPlans) {
      const entry = statsByWs.get(plan.workshopId) ?? {
        planCount: 0,
        totalPlannedQuantity: 0,
        totalActualQuantity: 0,
        dailyPlannedMap: new Map<string, number>(),
      };
      entry.planCount += 1;
      entry.totalPlannedQuantity += plan.plannedQuantity;
      statsByWs.set(plan.workshopId, entry);
    }

    for (const day of periodDays) {
      const wsId = planToWorkshop.get(day.productionPlanId);
      if (!wsId) continue;
      const entry = statsByWs.get(wsId);
      if (!entry) continue;
      entry.totalActualQuantity += day.actualQuantity;
      const dateStr = toIsoDateString(day.planDate);
      if (dateStr) {
        entry.dailyPlannedMap.set(
          dateStr,
          (entry.dailyPlannedMap.get(dateStr) ?? 0) + day.plannedQuantity,
        );
      }
    }

    return {
      items: workshops.map((ws) => {
        const st = statsByWs.get(ws.id);
        let peakDailyPlanned = 0;
        if (st) {
          for (const val of st.dailyPlannedMap.values()) {
            if (val > peakDailyPlanned) peakDailyPlanned = val;
          }
        }
        return {
          id: ws.id,
          workshopCode: ws.workshopCode,
          name: ws.name,
          manager: ws.manager ?? null,
          dailyCapacity: ws.dailyCapacity,
          status: ws.status,
          periodStats: {
            planCount: st?.planCount ?? 0,
            totalPlannedQuantity: st?.totalPlannedQuantity ?? 0,
            totalActualQuantity: st?.totalActualQuantity ?? 0,
            peakDailyPlanned,
          },
        };
      }),
    };
  }

  async searchEligiblePoProducts(
    query: QueryEligiblePoProductsDto,
  ): Promise<EligiblePoProductsResponse> {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.max(1, Math.min(100, query.limit ?? 30));

    // Quy tắc đã chốt: PO đang Nháp (draft) chưa được lên kế hoạch; PO/SP đã hủy hoặc PO archived bị chặn.
    // Sản phẩm ở ProductStatus.DRAFT thuộc PO đã thoát Nháp vẫn HỢP LỆ (đây là "Đang xử lý" trong erp-be).
    const qb = this.poProductsRepo
      .createQueryBuilder('pop')
      .innerJoin(PurchaseOrder, 'po', 'po.id = pop.purchaseOrderId')
      .where('po.archivedAt IS NULL')
      .andWhere('po.status NOT IN (:...blockedPoStatuses)', {
        blockedPoStatuses: [PoStatus.DRAFT, PoStatus.CANCELLED],
      })
      .andWhere('pop.status != :cancelledProductStatus', {
        cancelledProductStatus: ProductStatus.CANCELLED,
      });

    if (query.poId) {
      qb.andWhere('po.id = :poId', { poId: query.poId });
    }
    if (query.search?.trim()) {
      const term = `%${query.search.trim()}%`;
      qb.andWhere(
        `(po.poCode ILIKE :term OR po.customerPoCode ILIKE :term OR po.customerNameSnapshot ILIKE :term OR pop.productCode ILIKE :term OR pop.productName ILIKE :term)`,
        { term },
      );
    }

    qb.orderBy('po.createdAt', 'DESC').addOrderBy('pop.productCode', 'ASC');

    const allProducts = await qb.getMany();
    if (allProducts.length === 0) {
      return { items: [], total: 0, page, limit, totalPages: 0 };
    }

    const poIds = [...new Set(allProducts.map((p) => p.purchaseOrderId))];
    const productIds = allProducts.map((p) => p.id);

    const [pos, colors, existingPlans] = await Promise.all([
      this.poRepo.find({ where: { id: In(poIds) } }),
      this.colorsRepo.find({
        where: { productId: In(productIds) },
        order: { orderIndex: 'ASC' },
      }),
      this.plansRepo.find({
        where: { productId: In(productIds) },
        order: { planYear: 'ASC', planMonth: 'ASC' },
      }),
    ]);

    const colorIds = colors.map((c) => c.id);
    const colorSizes =
      colorIds.length === 0
        ? []
        : await this.colorSizesRepo.find({
            where: { productColorId: In(colorIds) },
            order: { orderIndex: 'ASC' },
          });

    const workshopIds = [...new Set(existingPlans.map((p) => p.workshopId))];
    const workshops =
      workshopIds.length === 0
        ? []
        : await this.workshopsRepo.find({ where: { id: In(workshopIds) } });

    const poById = new Map(pos.map((po) => [po.id, po]));
    const wsById = new Map(workshops.map((w) => [w.id, w]));

    const sizesByColor = new Map<
      string,
      Array<{ sizeLabel: string; quantity: number }>
    >();
    for (const sz of colorSizes) {
      const list = sizesByColor.get(sz.productColorId) ?? [];
      list.push({ sizeLabel: sz.sizeLabel, quantity: sz.quantity });
      sizesByColor.set(sz.productColorId, list);
    }

    const colorsByProduct = new Map<
      string,
      Array<{
        colorName: string;
        totalQuantity: number;
        sizes: Array<{ sizeLabel: string; quantity: number }>;
      }>
    >();
    for (const col of colors) {
      const szList = sizesByColor.get(col.id) ?? [];
      const totalQuantity = szList.reduce((acc, s) => acc + s.quantity, 0);
      const list = colorsByProduct.get(col.productId) ?? [];
      list.push({ colorName: col.colorName, totalQuantity, sizes: szList });
      colorsByProduct.set(col.productId, list);
    }

    const plansByProduct = new Map<string, ProductionPlan[]>();
    for (const pl of existingPlans) {
      const list = plansByProduct.get(pl.productId) ?? [];
      list.push(pl);
      plansByProduct.set(pl.productId, list);
    }

    let mapped: EligiblePoProductItem[] = allProducts.map((pop) => {
      const po = poById.get(pop.purchaseOrderId)!;
      const colorSummary = colorsByProduct.get(pop.id) ?? [];
      const orderQuantity = colorSummary.reduce(
        (sum, c) => sum + c.totalQuantity,
        0,
      );
      const pPlans = plansByProduct.get(pop.id) ?? [];
      const totalAllocatedAcrossPlans = pPlans.reduce(
        (sum, p) => sum + p.plannedQuantity,
        0,
      );
      return {
        productId: pop.id,
        purchaseOrderId: po.id,
        poCode: po.poCode,
        customerPoCode: po.customerPoCode ?? null,
        customerName: po.customerNameSnapshot,
        poStatus: po.status,
        poDeadline: toIsoDateString(po.deadline),
        productCode: pop.productCode,
        productName: pop.productName,
        category: pop.category ?? null,
        productStatus: pop.status,
        productDeadline: toIsoDateString(pop.deadline),
        orderQuantity,
        colorSummary,
        totalAllocatedAcrossPlans,
        unallocatedOrderQuantity: orderQuantity - totalAllocatedAcrossPlans,
        existingPlans: pPlans.map((pl) => ({
          planId: pl.id,
          workshopId: pl.workshopId,
          workshopName: wsById.get(pl.workshopId)?.name ?? '',
          planYear: pl.planYear,
          planMonth: pl.planMonth,
          plannedQuantity: pl.plannedQuantity,
        })),
      };
    });

    if (query.onlyUnallocated) {
      mapped = mapped.filter((item) => item.unallocatedOrderQuantity > 0);
    }

    const total = mapped.length;
    const totalPages = Math.ceil(total / limit) || 0;
    const start = (page - 1) * limit;
    const items = mapped.slice(start, start + limit);

    return { items, total, page, limit, totalPages };
  }

  async findAll(
    user: RequestUser,
    query: QueryProductionPlansDto,
  ): Promise<ProductionPlansListResponse> {
    const todayVN = getTodayVN();
    const todayParts = parseIsoDateParts(todayVN);
    const viewMode = query.viewMode ?? '1m';
    const year = query.year ?? todayParts.year;
    const month = query.month ?? todayParts.month;
    const periods = computePeriods(viewMode, year, month);

    const scope = await this.policy.resolveWorkshopScope(user);
    if (query.workshopId) {
      this.policy.assertWorkshopAccess(scope, query.workshopId);
    }

    const yesterdayVN = addCalendarDays(todayVN, -1);
    if (scope.mode === 'SCOPED' && scope.workshopIds.length === 0) {
      return {
        meta: {
          todayVN,
          yesterdayVN,
          viewMode,
          periods,
          scopeMode: scope.mode,
          hasAssignedWorkshops: false,
          availableCategories: [],
        },
        summary: this.metricsService.computeSummaryKpi([]),
        items: [],
      };
    }

    const qb = this.plansRepo.createQueryBuilder('plan');

    // Lọc các cặp (planYear, planMonth) thuộc kỳ hiển thị
    const periodClauses: string[] = [];
    const periodParams: Record<string, number> = {};
    periods.forEach((p, idx) => {
      periodClauses.push(
        `(plan.planYear = :py${idx} AND plan.planMonth = :pm${idx})`,
      );
      periodParams[`py${idx}`] = p.year;
      periodParams[`pm${idx}`] = p.month;
    });
    qb.where(`(${periodClauses.join(' OR ')})`, periodParams);

    if (query.workshopId) {
      qb.andWhere('plan.workshopId = :workshopId', {
        workshopId: query.workshopId,
      });
    } else if (scope.mode === 'SCOPED') {
      qb.andWhere('plan.workshopId IN (:...allowedWsIds)', {
        allowedWsIds: scope.workshopIds,
      });
    }

    qb.orderBy('plan.planYear', 'ASC')
      .addOrderBy('plan.planMonth', 'ASC')
      .addOrderBy('plan.createdAt', 'ASC');

    const rawPlans = await qb.getMany();
    let hydrated = await this.hydratePlans(rawPlans, todayVN);

    const availableCategories = [
      ...new Set(
        hydrated
          .map((item) => item.category?.trim())
          .filter((cat): cat is string => Boolean(cat)),
      ),
    ].sort((a, b) => a.localeCompare(b, 'vi'));

    if (query.category?.trim()) {
      const targetCat = query.category.trim().toLowerCase();
      hydrated = hydrated.filter(
        (item) => (item.category?.trim().toLowerCase() ?? '') === targetCat,
      );
    }

    if (query.search?.trim()) {
      const term = query.search.trim().toLowerCase();
      hydrated = hydrated.filter(
        (item) =>
          item.poCode.toLowerCase().includes(term) ||
          (item.customerPoCode?.toLowerCase().includes(term) ?? false) ||
          item.customerName.toLowerCase().includes(term) ||
          item.productCode.toLowerCase().includes(term) ||
          item.productName.toLowerCase().includes(term) ||
          item.workshopName.toLowerCase().includes(term) ||
          item.workshopCode.toLowerCase().includes(term),
      );
    }

    if (query.healthStatus && query.healthStatus !== 'all') {
      hydrated = hydrated.filter(
        (item) => item.metrics.paceHealth === query.healthStatus,
      );
    }

    if (query.feasibilityStatus && query.feasibilityStatus !== 'all') {
      hydrated = hydrated.filter(
        (item) => item.metrics.feasibility.status === query.feasibilityStatus,
      );
    }

    // Sắp xếp ổn định theo Xưởng -> Năm/Tháng -> Mã PO -> Mã SP
    hydrated.sort((a, b) => {
      const wsCmp = a.workshopCode.localeCompare(b.workshopCode);
      if (wsCmp !== 0) return wsCmp;
      if (a.planYear !== b.planYear) return a.planYear - b.planYear;
      if (a.planMonth !== b.planMonth) return a.planMonth - b.planMonth;
      const poCmp = a.poCode.localeCompare(b.poCode);
      if (poCmp !== 0) return poCmp;
      return a.productCode.localeCompare(b.productCode);
    });

    return {
      meta: {
        todayVN,
        yesterdayVN,
        viewMode,
        periods,
        scopeMode: scope.mode,
        hasAssignedWorkshops:
          scope.mode === 'ALL' || scope.workshopIds.length > 0,
        availableCategories,
      },
      summary: this.metricsService.computeSummaryKpi(hydrated),
      items: hydrated,
    };
  }

  async getProgressSummary(
    user: RequestUser,
    range: {
      fromYear?: number;
      fromMonth?: number;
      toYear?: number;
      toMonth?: number;
    },
  ): Promise<ProductionPlansListResponse['summary']> {
    const scope = await this.policy.resolveWorkshopScope(user);
    if (scope.mode === 'SCOPED' && scope.workshopIds.length === 0) {
      return this.metricsService.computeSummaryKpi([]);
    }

    const qb = this.plansRepo.createQueryBuilder('plan');
    if (
      range.fromYear !== undefined &&
      range.fromMonth !== undefined &&
      range.toYear !== undefined &&
      range.toMonth !== undefined
    ) {
      const fromKey = range.fromYear * 12 + range.fromMonth;
      const toKey = range.toYear * 12 + range.toMonth;
      qb.andWhere(
        '(plan.plan_year * 12 + plan.plan_month) BETWEEN :fromKey AND :toKey',
        { fromKey, toKey },
      );
    }

    if (scope.mode === 'SCOPED') {
      qb.andWhere('plan.workshopId IN (:...wsIds)', {
        wsIds: scope.workshopIds,
      });
    }

    const plans = await qb.getMany();
    if (plans.length === 0) {
      return this.metricsService.computeSummaryKpi([]);
    }

    const hydrated = await this.hydratePlans(plans, getTodayVN());
    return this.metricsService.computeSummaryKpi(hydrated);
  }

  async lockPlanOrThrow(
    manager: EntityManager,
    id: string,
    rowVersion?: number,
  ): Promise<ProductionPlan> {
    const plan = await manager.getRepository(ProductionPlan).findOne({
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!plan) {
      throw new NotFoundException({
        code: ErrorCode.PRODUCTION_PLAN_NOT_FOUND,
        message: 'Không tìm thấy dòng kế hoạch sản xuất.',
      });
    }
    if (rowVersion !== undefined && Number(plan.rowVersion) !== rowVersion) {
      throw new ConflictException({
        code: ErrorCode.STALE_PLAN_VERSION,
        message: 'Dòng kế hoạch đã được người khác cập nhật. Vui lòng tải lại.',
      });
    }
    return plan;
  }

  async findOne(
    user: RequestUser,
    id: string,
  ): Promise<ProductionPlanDetailResponse> {
    const plan = await this.plansRepo.findOne({ where: { id } });
    if (!plan) {
      throw new NotFoundException({
        code: ErrorCode.PRODUCTION_PLAN_NOT_FOUND,
        message: 'Không tìm thấy dòng kế hoạch sản xuất.',
      });
    }

    const scope = await this.policy.resolveWorkshopScope(user);
    this.policy.assertWorkshopAccess(scope, plan.workshopId);

    const todayVN = getTodayVN();
    const [view] = await this.hydratePlans([plan], todayVN);

    // Lấy các dòng cùng productId trong phạm vi được phép xem của user
    const siblingQb = this.plansRepo
      .createQueryBuilder('sp')
      .where('sp.productId = :productId', { productId: plan.productId })
      .andWhere('sp.id != :id', { id: plan.id })
      .orderBy('sp.planYear', 'ASC')
      .addOrderBy('sp.planMonth', 'ASC');

    if (scope.mode === 'SCOPED') {
      if (scope.workshopIds.length === 0) {
        return { ...view, siblingPlans: [] };
      }
      siblingQb.andWhere('sp.workshopId IN (:...wsIds)', {
        wsIds: scope.workshopIds,
      });
    }

    const siblings = await siblingQb.getMany();
    const siblingIds = siblings.map((s) => s.id);
    const siblingWsIds = [...new Set(siblings.map((s) => s.workshopId))];

    const [siblingWorkshops, siblingDays] = await Promise.all([
      siblingWsIds.length === 0
        ? []
        : this.workshopsRepo.find({ where: { id: In(siblingWsIds) } }),
      siblingIds.length === 0
        ? []
        : this.daysRepo.find({
            where: { productionPlanId: In(siblingIds) },
          }),
    ]);

    const wsMap = new Map(siblingWorkshops.map((w) => [w.id, w]));
    const actualByPlan = new Map<string, number>();
    for (const d of siblingDays) {
      actualByPlan.set(
        d.productionPlanId,
        (actualByPlan.get(d.productionPlanId) ?? 0) + d.actualQuantity,
      );
    }

    return {
      ...view,
      siblingPlans: siblings.map((s) => ({
        id: s.id,
        workshopId: s.workshopId,
        workshopCode: wsMap.get(s.workshopId)?.workshopCode ?? '',
        workshopName: wsMap.get(s.workshopId)?.name ?? '',
        planYear: s.planYear,
        planMonth: s.planMonth,
        plannedQuantity: s.plannedQuantity,
        totalActualQuantity: actualByPlan.get(s.id) ?? 0,
      })),
    };
  }

  async create(
    dto: CreateProductionPlanDto,
    actor: RequestUser,
  ): Promise<ProductionPlanView> {
    const { product, po, workshop } = await this.validateCreateReferences(
      dto.productId,
      dto.workshopId,
    );

    const todayVN = getTodayVN();
    this.assertNotPastForNewPlan(
      dto.planYear,
      dto.planMonth,
      dto.days,
      todayVN,
    );

    this.validateDateBounds(
      dto.planYear,
      dto.planMonth,
      dto.startDate ?? null,
      dto.endDate ?? null,
      dto.days,
    );

    const existing = await this.plansRepo.findOne({
      where: {
        productId: dto.productId,
        workshopId: dto.workshopId,
        planYear: dto.planYear,
        planMonth: dto.planMonth,
      },
    });
    if (existing) {
      throw new ConflictException({
        code: ErrorCode.DUPLICATE_PRODUCTION_PLAN,
        message: `Sản phẩm ${product.productCode} đã có kế hoạch tại ${workshop.name} trong tháng ${String(dto.planMonth).padStart(2, '0')}/${dto.planYear}.`,
      });
    }

    const daysToPersist = this.resolveInitialDays(dto, workshop.dailyCapacity);
    this.assertNotPastForNewPlan(
      dto.planYear,
      dto.planMonth,
      daysToPersist,
      todayVN,
    );

    let createdId: string;
    try {
      createdId = await this.dataSource.transaction(async (manager) => {
        const now = new Date();
        const planRepo = manager.getRepository(ProductionPlan);
        const dayRepo = manager.getRepository(ProductionPlanDay);

        const savedPlan = await planRepo.save(
          planRepo.create({
            productId: dto.productId,
            workshopId: dto.workshopId,
            planYear: dto.planYear,
            planMonth: dto.planMonth,
            plannedQuantity: dto.plannedQuantity,
            startDate: dto.startDate ?? null,
            endDate: dto.endDate ?? null,
            note: dto.note?.trim() || null,
            rowVersion: 1,
            createdBy: actor.id,
            updatedBy: actor.id,
            createdAt: now,
            updatedAt: now,
          }),
        );

        if (daysToPersist.length > 0) {
          await dayRepo.save(
            daysToPersist.map((d) =>
              dayRepo.create({
                productionPlanId: savedPlan.id,
                planDate: d.planDate,
                plannedQuantity: d.plannedQuantity,
                actualQuantity: 0,
                isManualOverride: Boolean(d.isManualOverride),
              }),
            ),
          );
        }

        await this.auditService.recordEntityChange(manager, {
          aggregateType: 'ProductionPlan',
          aggregateId: savedPlan.id,
          actorId: actor.id,
          actorRole: actor.roleCode,
          targetLabel: `${po.poCode} / ${product.productCode} — ${workshop.name} (${String(dto.planMonth).padStart(2, '0')}/${dto.planYear})`,
          eventType: AuditEventType.CREATED,
          reason: 'Tạo mới kế hoạch sản xuất',
          changes: [
            {
              fieldName: 'workshopName',
              oldValue: null,
              newValue: `${workshop.workshopCode} - ${workshop.name}`,
            },
            {
              fieldName: 'plannedQuantity',
              oldValue: null,
              newValue: dto.plannedQuantity,
            },
            {
              fieldName: 'startDate',
              oldValue: null,
              newValue: dto.startDate ?? null,
            },
            {
              fieldName: 'endDate',
              oldValue: null,
              newValue: dto.endDate ?? null,
            },
          ],
        });

        return savedPlan.id;
      });
    } catch (err: unknown) {
      const pgCode =
        (err as { driverError?: { code?: string }; code?: string })?.driverError
          ?.code ?? (err as { code?: string })?.code;
      if (pgCode === '23505') {
        throw new ConflictException({
          code: ErrorCode.DUPLICATE_PRODUCTION_PLAN,
          message: `Sản phẩm ${product.productCode} đã có kế hoạch tại ${workshop.name} trong tháng ${String(dto.planMonth).padStart(2, '0')}/${dto.planYear}.`,
        });
      }
      throw err;
    }

    await this.sseService.emitPlanEvent({
      event: 'plans:created',
      workshopIds: [dto.workshopId],
      periods: [{ year: dto.planYear, month: dto.planMonth }],
      planIds: [createdId],
      actorId: actor.id,
      timestamp: new Date().toISOString(),
    });

    const [hydrated] = await this.hydratePlansByIds([createdId], getTodayVN());
    return hydrated;
  }

  async batchUpsert(
    dto: BatchProductionPlansDto,
    actor: RequestUser,
  ): Promise<{ items: ProductionPlanView[] }> {
    const { product, po, workshop } = await this.validateCreateReferences(
      dto.productId,
      dto.workshopId,
    );

    const todayVN = getTodayVN();
    const seenPeriods = new Set<string>();
    for (const m of dto.months) {
      const key = `${m.planYear}-${m.planMonth}`;
      if (seenPeriods.has(key)) {
        throw new BadRequestException({
          code: ErrorCode.DUPLICATE_PRODUCTION_PLAN,
          message: `Tháng ${String(m.planMonth).padStart(2, '0')}/${m.planYear} bị trùng lặp trong cùng lần lưu.`,
        });
      }
      seenPeriods.add(key);
      if (!m.planId) {
        this.assertNotPastForNewPlan(m.planYear, m.planMonth, m.days, todayVN);
      }
      this.validateDateBounds(
        m.planYear,
        m.planMonth,
        m.startDate ?? null,
        m.endDate ?? null,
        m.days,
      );
    }

    const affectedPlanIds = await this.dataSource.transaction(
      async (manager) => {
        const planRepo = manager.getRepository(ProductionPlan);
        const dayRepo = manager.getRepository(ProductionPlanDay);
        const now = new Date();
        const ids: string[] = [];

        for (const m of dto.months) {
          let existing: ProductionPlan | null = null;
          if (m.planId) {
            existing = await planRepo.findOne({
              where: { id: m.planId },
              lock: { mode: 'pessimistic_write' },
            });
            if (!existing) {
              throw new NotFoundException({
                code: ErrorCode.PRODUCTION_PLAN_NOT_FOUND,
                message: `Không tìm thấy kế hoạch tháng ${String(m.planMonth).padStart(2, '0')}/${m.planYear}.`,
              });
            }
            if (
              existing.productId !== dto.productId ||
              existing.workshopId !== dto.workshopId ||
              existing.planYear !== m.planYear ||
              existing.planMonth !== m.planMonth
            ) {
              throw new BadRequestException({
                code: ErrorCode.INVALID_DATE_RANGE,
                message: `Mã kế hoạch không khớp với sản phẩm, xưởng hoặc tháng ${String(m.planMonth).padStart(2, '0')}/${m.planYear}.`,
              });
            }
          } else {
            existing = await planRepo.findOne({
              where: {
                productId: dto.productId,
                workshopId: dto.workshopId,
                planYear: m.planYear,
                planMonth: m.planMonth,
              },
              lock: { mode: 'pessimistic_write' },
            });
          }

          if (!m.planId && existing) {
            throw new ConflictException({
              code: ErrorCode.DUPLICATE_PRODUCTION_PLAN,
              message: `Sản phẩm ${product.productCode} đã có kế hoạch tại ${workshop.name} trong tháng ${String(m.planMonth).padStart(2, '0')}/${m.planYear}.`,
              details: {
                planId: existing.id,
                rowVersion: Number(existing.rowVersion),
                plannedQuantity: existing.plannedQuantity,
                planYear: m.planYear,
                planMonth: m.planMonth,
              },
            });
          }

          const touchesDays =
            m.days !== undefined || m.distributionMode !== undefined;
          const daysInput = touchesDays
            ? this.resolveInitialDays(m, workshop.dailyCapacity)
            : [];

          if (!existing) {
            this.assertNotPastForNewPlan(
              m.planYear,
              m.planMonth,
              daysInput,
              todayVN,
            );
            try {
              existing = await planRepo.save(
                planRepo.create({
                  productId: dto.productId,
                  workshopId: dto.workshopId,
                  planYear: m.planYear,
                  planMonth: m.planMonth,
                  plannedQuantity: m.plannedQuantity,
                  startDate: m.startDate ?? null,
                  endDate: m.endDate ?? null,
                  note: m.note?.trim() || null,
                  rowVersion: 1,
                  createdBy: actor.id,
                  updatedBy: actor.id,
                  createdAt: now,
                  updatedAt: now,
                }),
              );
            } catch (err: unknown) {
              const pgErr = err as {
                code?: string;
                driverError?: { code?: string };
              };
              if (
                pgErr?.code === '23505' ||
                pgErr?.driverError?.code === '23505'
              ) {
                throw new ConflictException({
                  code: ErrorCode.DUPLICATE_PRODUCTION_PLAN,
                  message: `Sản phẩm ${product.productCode} đã có kế hoạch tại ${workshop.name} trong tháng ${String(m.planMonth).padStart(2, '0')}/${m.planYear}.`,
                });
              }
              throw err;
            }
            if (daysInput.length > 0) {
              await dayRepo.save(
                daysInput.map((d) =>
                  dayRepo.create({
                    productionPlanId: existing!.id,
                    planDate: d.planDate,
                    plannedQuantity: d.plannedQuantity,
                    actualQuantity: 0,
                    isManualOverride: Boolean(d.isManualOverride),
                  }),
                ),
              );
            }
            await this.auditService.recordEntityChange(manager, {
              aggregateType: 'ProductionPlan',
              aggregateId: existing.id,
              actorId: actor.id,
              actorRole: actor.roleCode,
              targetLabel: `${po.poCode} / ${product.productCode} — ${workshop.name} (${String(m.planMonth).padStart(2, '0')}/${m.planYear})`,
              eventType: AuditEventType.CREATED,
              reason: 'Tạo kế hoạch đa tháng (batch)',
              changes: [
                {
                  fieldName: 'plannedQuantity',
                  oldValue: null,
                  newValue: m.plannedQuantity,
                },
                ...daysInput.map((d) => ({
                  fieldName: `${d.planDate}::plannedQuantityDay`,
                  oldValue: 0,
                  newValue: d.plannedQuantity,
                })),
              ],
            });
          } else {
            if (m.rowVersion === undefined) {
              throw new BadRequestException({
                code: ErrorCode.VALIDATION_ERROR,
                message: `Thiếu rowVersion khi cập nhật kế hoạch tháng ${String(m.planMonth).padStart(2, '0')}/${m.planYear}.`,
              });
            }
            if (Number(existing.rowVersion) !== m.rowVersion) {
              throw new ConflictException({
                code: ErrorCode.STALE_PLAN_VERSION,
                message: `Kế hoạch tháng ${String(m.planMonth).padStart(2, '0')}/${m.planYear} đã được người khác cập nhật. Vui lòng tải lại.`,
              });
            }
            const oldPlanned = existing.plannedQuantity;
            existing.plannedQuantity = m.plannedQuantity;
            if (m.startDate !== undefined) existing.startDate = m.startDate;
            if (m.endDate !== undefined) existing.endDate = m.endDate;
            if (m.note !== undefined) existing.note = m.note?.trim() || null;
            existing.rowVersion = Number(existing.rowVersion) + 1;
            existing.updatedBy = actor.id;
            existing.updatedAt = now;
            await planRepo.save(existing);

            const dayChanges = touchesDays
              ? await this.upsertPlanDaysPreservingActuals(
                  manager,
                  existing.id,
                  daysInput,
                  true,
                )
              : [];

            await this.auditService.recordEntityChange(manager, {
              aggregateType: 'ProductionPlan',
              aggregateId: existing.id,
              actorId: actor.id,
              actorRole: actor.roleCode,
              targetLabel: `${po.poCode} / ${product.productCode} — ${workshop.name} (${String(m.planMonth).padStart(2, '0')}/${m.planYear})`,
              eventType: AuditEventType.UPDATED,
              reason: 'Cập nhật kế hoạch đa tháng (batch)',
              changes: [
                {
                  fieldName: 'plannedQuantity',
                  oldValue: oldPlanned,
                  newValue: m.plannedQuantity,
                },
                ...dayChanges,
              ],
            });
          }

          ids.push(existing.id);
        }

        return ids;
      },
    );

    await this.sseService.emitPlanEvent({
      event: 'plans:updated',
      workshopIds: [dto.workshopId],
      periods: dto.months.map((m) => ({
        year: m.planYear,
        month: m.planMonth,
      })),
      planIds: affectedPlanIds,
      actorId: actor.id,
      timestamp: new Date().toISOString(),
    });

    const items = await this.hydratePlansByIds(affectedPlanIds, getTodayVN());
    return { items };
  }

  async update(
    id: string,
    dto: UpdateProductionPlanDto,
    actor: RequestUser,
  ): Promise<ProductionPlanView> {
    const plan = await this.plansRepo.findOne({ where: { id } });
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
          'Dòng kế hoạch này vừa được người khác cập nhật. Vui lòng tải lại dữ liệu mới nhất.',
      });
    }

    const nextStart =
      dto.startDate !== undefined
        ? dto.startDate
        : toIsoDateString(plan.startDate);
    const nextEnd =
      dto.endDate !== undefined ? dto.endDate : toIsoDateString(plan.endDate);

    this.validateDateBounds(
      plan.planYear,
      plan.planMonth,
      nextStart,
      nextEnd,
      dto.days,
    );

    const label = await this.buildPlanTargetLabel(plan);

    await this.dataSource.transaction(async (manager) => {
      const planRepo = manager.getRepository(ProductionPlan);
      const lockedPlan = await planRepo.findOne({
        where: { id: plan.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!lockedPlan) {
        throw new NotFoundException({
          code: ErrorCode.PRODUCTION_PLAN_NOT_FOUND,
          message: 'Không tìm thấy dòng kế hoạch sản xuất.',
        });
      }
      if (
        dto.rowVersion !== undefined &&
        Number(lockedPlan.rowVersion) !== dto.rowVersion
      ) {
        throw new ConflictException({
          code: ErrorCode.STALE_PLAN_VERSION,
          message:
            'Dòng kế hoạch này vừa được người khác cập nhật. Vui lòng tải lại dữ liệu mới nhất.',
        });
      }

      const changes: EntityFieldChange[] = [];

      if (
        dto.plannedQuantity !== undefined &&
        dto.plannedQuantity !== lockedPlan.plannedQuantity
      ) {
        changes.push({
          fieldName: 'plannedQuantity',
          oldValue: lockedPlan.plannedQuantity,
          newValue: dto.plannedQuantity,
        });
        lockedPlan.plannedQuantity = dto.plannedQuantity;
      }

      const prevStart = toIsoDateString(lockedPlan.startDate);
      if (dto.startDate !== undefined && dto.startDate !== prevStart) {
        changes.push({
          fieldName: 'startDate',
          oldValue: prevStart,
          newValue: dto.startDate,
        });
        lockedPlan.startDate = dto.startDate;
      }

      const prevEnd = toIsoDateString(lockedPlan.endDate);
      if (dto.endDate !== undefined && dto.endDate !== prevEnd) {
        changes.push({
          fieldName: 'endDate',
          oldValue: prevEnd,
          newValue: dto.endDate,
        });
        lockedPlan.endDate = dto.endDate;
      }

      const nextNote =
        dto.note !== undefined ? dto.note?.trim() || null : lockedPlan.note;
      if (dto.note !== undefined && nextNote !== lockedPlan.note) {
        changes.push({
          fieldName: 'note',
          oldValue: lockedPlan.note,
          newValue: nextNote,
        });
        lockedPlan.note = nextNote;
      }

      if (dto.days) {
        const dayChanges = await this.upsertPlanDaysPreservingActuals(
          manager,
          lockedPlan.id,
          dto.days,
          true,
        );
        changes.push(...dayChanges);
      }

      lockedPlan.rowVersion = Number(lockedPlan.rowVersion) + 1;
      lockedPlan.updatedBy = actor.id;
      lockedPlan.updatedAt = new Date();
      await planRepo.save(lockedPlan);

      await this.auditService.recordEntityChange(manager, {
        aggregateType: 'ProductionPlan',
        aggregateId: lockedPlan.id,
        actorId: actor.id,
        actorRole: actor.roleCode,
        targetLabel: label,
        eventType: AuditEventType.UPDATED,
        reason: dto.reason?.trim() || 'Cập nhật kế hoạch sản xuất',
        changes,
      });
    });

    await this.sseService.emitPlanEvent({
      event: 'plans:updated',
      workshopIds: [plan.workshopId],
      periods: [{ year: plan.planYear, month: plan.planMonth }],
      planIds: [plan.id],
      actorId: actor.id,
      timestamp: new Date().toISOString(),
    });

    const [hydrated] = await this.hydratePlansByIds([plan.id], getTodayVN());
    return hydrated;
  }

  async updateDays(
    id: string,
    dto: UpdatePlanDaysDto,
    actor: RequestUser,
  ): Promise<ProductionPlanView> {
    const plan = await this.plansRepo.findOne({ where: { id } });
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
          'Dòng kế hoạch này vừa được người khác cập nhật. Vui lòng tải lại.',
      });
    }

    if (dto.updates?.length) {
      for (const u of dto.updates) {
        if (!isDateInYearMonth(u.planDate, plan.planYear, plan.planMonth)) {
          throw new BadRequestException({
            code: ErrorCode.INVALID_DATE_RANGE,
            message: `Ngày ${u.planDate} không thuộc tháng ${String(plan.planMonth).padStart(2, '0')}/${plan.planYear}.`,
          });
        }
      }
    }

    const label = await this.buildPlanTargetLabel(plan);

    await this.dataSource.transaction(async (manager) => {
      const dayRepo = manager.getRepository(ProductionPlanDay);
      const planRepo = manager.getRepository(ProductionPlan);
      const lockedPlan = await planRepo.findOne({
        where: { id: plan.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!lockedPlan) {
        throw new NotFoundException({
          code: ErrorCode.PRODUCTION_PLAN_NOT_FOUND,
          message: 'Không tìm thấy dòng kế hoạch sản xuất.',
        });
      }
      if (
        dto.rowVersion !== undefined &&
        Number(lockedPlan.rowVersion) !== dto.rowVersion
      ) {
        throw new ConflictException({
          code: ErrorCode.STALE_PLAN_VERSION,
          message:
            'Dòng kế hoạch này vừa được người khác cập nhật. Vui lòng tải lại.',
        });
      }
      const changes: EntityFieldChange[] = [];

      if (dto.unlockAll) {
        const locked = await dayRepo.find({
          where: { productionPlanId: plan.id, isManualOverride: true },
        });
        for (const row of locked) {
          row.isManualOverride = false;
          const dateStr = toIsoDateString(row.planDate) ?? '';
          changes.push({
            fieldName: `${dateStr}::isManualOverrideDay`,
            oldValue: true,
            newValue: false,
          });
        }
        if (locked.length > 0) await dayRepo.save(locked);
      } else if (dto.unlockDates?.length) {
        const existingDays = await dayRepo.find({
          where: { productionPlanId: plan.id },
        });
        const unlockSet = new Set(dto.unlockDates);
        const toSave: ProductionPlanDay[] = [];
        for (const row of existingDays) {
          const dateStr = toIsoDateString(row.planDate) ?? '';
          if (unlockSet.has(dateStr) && row.isManualOverride) {
            row.isManualOverride = false;
            toSave.push(row);
            changes.push({
              fieldName: `${dateStr}::isManualOverrideDay`,
              oldValue: true,
              newValue: false,
            });
          }
        }
        if (toSave.length > 0) await dayRepo.save(toSave);
      }

      if (dto.updates?.length) {
        const updateChanges = await this.upsertPlanDaysPreservingActuals(
          manager,
          plan.id,
          dto.updates.map((u) => ({
            ...u,
            isManualOverride: u.isManualOverride ?? true,
          })),
          false,
        );
        changes.push(...updateChanges);
      }

      await planRepo.update(lockedPlan.id, {
        rowVersion: Number(lockedPlan.rowVersion) + 1,
        updatedBy: actor.id,
        updatedAt: new Date(),
      });

      await this.auditService.recordEntityChange(manager, {
        aggregateType: 'ProductionPlan',
        aggregateId: lockedPlan.id,
        actorId: actor.id,
        actorRole: actor.roleCode,
        targetLabel: label,
        eventType: AuditEventType.UPDATED,
        reason: dto.reason?.trim() || 'Cập nhật kế hoạch ngày / mở khóa ô',
        changes,
      });
    });

    await this.sseService.emitPlanEvent({
      event: 'plans:updated',
      workshopIds: [plan.workshopId],
      periods: [{ year: plan.planYear, month: plan.planMonth }],
      planIds: [plan.id],
      actorId: actor.id,
      timestamp: new Date().toISOString(),
    });

    const [hydrated] = await this.hydratePlansByIds([plan.id], getTodayVN());
    return hydrated;
  }

  async toggleActualUnlock(
    id: string,
    dto: ToggleActualUnlockDto,
    actor: RequestUser,
  ): Promise<ProductionPlanView> {
    if (!this.policy.isFullAccessRole(actor.roleCode)) {
      throw new ForbiddenException({
        code: ErrorCode.FORBIDDEN,
        message: 'Chỉ TPKH hoặc SA mới có quyền mở khóa chấm bù cho NVKH.',
      });
    }
    const plan = await this.plansRepo.findOne({ where: { id } });
    if (!plan) {
      throw new NotFoundException({
        code: ErrorCode.PRODUCTION_PLAN_NOT_FOUND,
        message: 'Không tìm thấy dòng kế hoạch sản xuất.',
      });
    }

    const label = await this.buildPlanTargetLabel(plan);
    const hours = dto.hours ?? 24;
    const nextUnlock = dto.unlocked
      ? new Date(Date.now() + hours * 3600 * 1000)
      : null;

    await this.dataSource.transaction(async (manager) => {
      const planRepo = manager.getRepository(ProductionPlan);
      const lockedPlan = await planRepo.findOne({
        where: { id: plan.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!lockedPlan) {
        throw new NotFoundException({
          code: ErrorCode.PRODUCTION_PLAN_NOT_FOUND,
          message: 'Không tìm thấy dòng kế hoạch sản xuất.',
        });
      }
      const oldUnlock = lockedPlan.actualUnlockUntil?.toISOString() ?? null;
      lockedPlan.actualUnlockUntil = nextUnlock;
      lockedPlan.rowVersion = Number(lockedPlan.rowVersion) + 1;
      lockedPlan.updatedBy = actor.id;
      lockedPlan.updatedAt = new Date();
      await planRepo.save(lockedPlan);

      await this.auditService.recordEntityChange(manager, {
        aggregateType: 'ProductionPlan',
        aggregateId: plan.id,
        actorId: actor.id,
        actorRole: actor.roleCode,
        targetLabel: label,
        eventType: AuditEventType.UPDATED,
        reason:
          dto.reason?.trim() ||
          (dto.unlocked
            ? `Mở khóa chấm bù sản lượng thực tế cho NVKH (${hours} giờ)`
            : 'Khóa lại quyền chấm bù sản lượng quá khứ của NVKH'),
        changes: [
          {
            fieldName: 'actualUnlockUntil',
            oldValue: oldUnlock,
            newValue: nextUnlock?.toISOString() ?? null,
          },
        ],
      });
    });

    await this.sseService.emitPlanEvent({
      event: 'plans:updated',
      workshopIds: [plan.workshopId],
      periods: [{ year: plan.planYear, month: plan.planMonth }],
      planIds: [plan.id],
      actorId: actor.id,
      timestamp: new Date().toISOString(),
    });

    const [hydrated] = await this.hydratePlansByIds([plan.id], getTodayVN());
    return hydrated;
  }

  async updateActuals(
    id: string,
    dto: UpdatePlanActualsDto,
    actor: RequestUser,
  ): Promise<ProductionPlanView> {
    const plan = await this.plansRepo.findOne({ where: { id } });
    if (!plan) {
      throw new NotFoundException({
        code: ErrorCode.PRODUCTION_PLAN_NOT_FOUND,
        message: 'Không tìm thấy dòng kế hoạch sản xuất.',
      });
    }

    const scope = await this.policy.resolveWorkshopScope(actor);
    this.policy.assertWorkshopAccess(scope, plan.workshopId);

    const todayVN = getTodayVN();
    for (const entry of dto.entries) {
      if (!isDateInYearMonth(entry.planDate, plan.planYear, plan.planMonth)) {
        throw new BadRequestException({
          code: ErrorCode.INVALID_DATE_RANGE,
          message: `Ngày ${entry.planDate} không thuộc tháng ${String(plan.planMonth).padStart(2, '0')}/${plan.planYear}.`,
        });
      }
      this.policy.assertActualDateAllowed(
        actor,
        entry.planDate,
        todayVN,
        plan.actualUnlockUntil,
      );
    }

    const label = await this.buildPlanTargetLabel(plan);

    await this.dataSource.transaction(async (manager) => {
      const dayRepo = manager.getRepository(ProductionPlanDay);
      const planRepo = manager.getRepository(ProductionPlan);
      const lockedPlan = await planRepo.findOne({
        where: { id: plan.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (!lockedPlan) {
        throw new NotFoundException({
          code: ErrorCode.PRODUCTION_PLAN_NOT_FOUND,
          message: 'Kế hoạch này vừa bị xóa. Vui lòng tải lại.',
        });
      }
      const existingDays = await dayRepo.find({
        where: { productionPlanId: lockedPlan.id },
      });
      const byDate = new Map(
        existingDays.map((d) => [toIsoDateString(d.planDate) ?? '', d]),
      );

      const changes: EntityFieldChange[] = [];
      const toSave: ProductionPlanDay[] = [];

      for (const entry of dto.entries) {
        const existing = byDate.get(entry.planDate);
        if (existing) {
          if (existing.actualQuantity !== entry.actualQuantity) {
            changes.push({
              fieldName: `${entry.planDate}::actualQuantityDay`,
              oldValue: existing.actualQuantity,
              newValue: entry.actualQuantity,
            });
            existing.actualQuantity = entry.actualQuantity;
            toSave.push(existing);
          }
        } else if (entry.actualQuantity > 0) {
          changes.push({
            fieldName: `${entry.planDate}::actualQuantityDay`,
            oldValue: 0,
            newValue: entry.actualQuantity,
          });
          const created = dayRepo.create({
            productionPlanId: plan.id,
            planDate: entry.planDate,
            plannedQuantity: 0,
            actualQuantity: entry.actualQuantity,
            isManualOverride: false,
          });
          byDate.set(entry.planDate, created);
          toSave.push(created);
        }
      }

      if (toSave.length > 0) {
        await dayRepo.save(toSave);
      }

      // Chỉ cập nhật metadata sửa đổi, KHÔNG save(plan) cả entity để tránh ghi đè sửa đổi đồng thời của TPKH
      await planRepo.update(plan.id, {
        updatedBy: actor.id,
        updatedAt: new Date(),
      });

      await this.auditService.recordEntityChange(manager, {
        aggregateType: 'ProductionPlan',
        aggregateId: plan.id,
        actorId: actor.id,
        actorRole: actor.roleCode,
        targetLabel: label,
        eventType: AuditEventType.UPDATED,
        reason: dto.note?.trim() || 'Cập nhật sản lượng thực tế xưởng',
        changes,
      });
    });

    await this.sseService.emitPlanEvent({
      event: 'plans:actuals_updated',
      workshopIds: [plan.workshopId],
      periods: [{ year: plan.planYear, month: plan.planMonth }],
      planIds: [plan.id],
      actorId: actor.id,
      timestamp: new Date().toISOString(),
    });

    const [hydrated] = await this.hydratePlansByIds([plan.id], todayVN);
    return hydrated;
  }

  async remove(
    id: string,
    force: boolean,
    actor: RequestUser,
  ): Promise<DeletePlanResponse> {
    const plan = await this.plansRepo.findOne({ where: { id } });
    if (!plan) {
      throw new NotFoundException({
        code: ErrorCode.PRODUCTION_PLAN_NOT_FOUND,
        message: 'Không tìm thấy dòng kế hoạch sản xuất.',
      });
    }

    const [workshop, product] = await Promise.all([
      this.workshopsRepo.findOne({ where: { id: plan.workshopId } }),
      this.poProductsRepo.findOne({ where: { id: plan.productId } }),
    ]);

    const label = await this.buildPlanTargetLabel(plan);

    const totalActualQuantity = await this.dataSource.transaction(
      async (manager) => {
        const lockedPlan = await this.lockPlanOrThrow(manager, plan.id);
        const days = await manager.getRepository(ProductionPlanDay).find({
          where: { productionPlanId: lockedPlan.id },
        });

        const daysWithActual = days
          .filter((d) => d.actualQuantity > 0)
          .sort((a, b) =>
            (toIsoDateString(a.planDate) ?? '').localeCompare(
              toIsoDateString(b.planDate) ?? '',
            ),
          );
        const actualTotal = daysWithActual.reduce(
          (sum, d) => sum + d.actualQuantity,
          0,
        );

        if (actualTotal > 0 && !force) {
          throw new ConflictException({
            code: ErrorCode.PLAN_HAS_ACTUAL_PRODUCTION,
            message: `Kế hoạch này đã có ${actualTotal} sản phẩm thực tế trong ${daysWithActual.length} ngày tại ${workshop?.name ?? 'xưởng'}. Nếu xóa sẽ mất toàn bộ dữ liệu lịch sử sản xuất xưởng.`,
            details: {
              planId: lockedPlan.id,
              productCode: product?.productCode ?? '',
              productName: product?.productName ?? '',
              workshopName: workshop?.name ?? '',
              planYear: lockedPlan.planYear,
              planMonth: lockedPlan.planMonth,
              totalActualQuantity: actualTotal,
              daysWithActualCount: daysWithActual.length,
            },
          });
        }

        const changes: EntityFieldChange[] = [
          {
            fieldName: 'workshopName',
            oldValue: workshop
              ? `${workshop.workshopCode} - ${workshop.name}`
              : lockedPlan.workshopId,
            newValue: null,
          },
          {
            fieldName: 'plannedQuantity',
            oldValue: lockedPlan.plannedQuantity,
            newValue: null,
          },
          {
            fieldName: 'deletedActualTotal',
            oldValue: actualTotal,
            newValue: 0,
          },
        ];

        // Chụp toàn bộ các ngày đã có sản lượng thực tế vào vết kiểm toán trước khi xóa
        for (const d of daysWithActual) {
          const dateStr = toIsoDateString(d.planDate) ?? '';
          changes.push({
            fieldName: `${dateStr}::actualQuantityDay`,
            oldValue: d.actualQuantity,
            newValue: null,
          });
        }

        await this.auditService.recordEntityChange(manager, {
          aggregateType: 'ProductionPlan',
          aggregateId: lockedPlan.id,
          actorId: actor.id,
          actorRole: actor.roleCode,
          targetLabel: label,
          eventType: AuditEventType.DELETED,
          reason:
            actualTotal > 0
              ? `Xóa kế hoạch đã xác nhận mất toàn bộ dữ liệu sản lượng thực tế xưởng (${actualTotal} sp trong ${daysWithActual.length} ngày)`
              : 'Xóa kế hoạch sản xuất (chưa phát sinh sản lượng thực tế)',
          changes,
        });

        await manager
          .getRepository(ProductionPlan)
          .delete({ id: lockedPlan.id });

        return actualTotal;
      },
    );

    await this.sseService.emitPlanEvent({
      event: 'plans:deleted',
      workshopIds: [plan.workshopId],
      periods: [{ year: plan.planYear, month: plan.planMonth }],
      planIds: [plan.id],
      actorId: actor.id,
      timestamp: new Date().toISOString(),
    });

    return {
      deletedId: plan.id,
      hadActualProduction: totalActualQuantity > 0,
      deletedActualTotal: totalActualQuantity,
    };
  }

  async hydratePlansByIds(
    planIds: string[],
    todayVN: string,
  ): Promise<ProductionPlanView[]> {
    if (planIds.length === 0) return [];
    const plans = await this.plansRepo.find({ where: { id: In(planIds) } });
    const byId = new Map(plans.map((p) => [p.id, p]));
    const ordered = planIds
      .map((id) => byId.get(id))
      .filter((p): p is ProductionPlan => Boolean(p));
    return this.hydratePlans(ordered, todayVN);
  }

  async hydratePlans(
    plans: ProductionPlan[],
    todayVN: string,
  ): Promise<ProductionPlanView[]> {
    if (plans.length === 0) return [];

    const planIds = plans.map((p) => p.id);
    const productIds = [...new Set(plans.map((p) => p.productId))];
    const workshopIds = [...new Set(plans.map((p) => p.workshopId))];

    const [days, products, workshops, colors, allPlansOfProducts] =
      await Promise.all([
        this.daysRepo.find({ where: { productionPlanId: In(planIds) } }),
        this.poProductsRepo.find({ where: { id: In(productIds) } }),
        this.workshopsRepo.find({ where: { id: In(workshopIds) } }),
        this.colorsRepo.find({ where: { productId: In(productIds) } }),
        this.plansRepo.find({ where: { productId: In(productIds) } }),
      ]);

    const poIds = [...new Set(products.map((p) => p.purchaseOrderId))];
    const colorIds = colors.map((c) => c.id);
    const allProductPlanIds = allPlansOfProducts.map((p) => p.id);

    const [pos, colorSizes, allProductDays] = await Promise.all([
      poIds.length === 0 ? [] : this.poRepo.find({ where: { id: In(poIds) } }),
      colorIds.length === 0
        ? []
        : this.colorSizesRepo.find({
            where: { productColorId: In(colorIds) },
          }),
      allProductPlanIds.length === 0
        ? []
        : this.daysRepo.find({
            where: { productionPlanId: In(allProductPlanIds) },
            select: ['productionPlanId', 'actualQuantity'],
          }),
    ]);

    const productById = new Map(products.map((p) => [p.id, p]));
    const poById = new Map(pos.map((po) => [po.id, po]));
    const wsById = new Map(workshops.map((w) => [w.id, w]));

    const colorToProduct = new Map(colors.map((c) => [c.id, c.productId]));
    const orderQtyByProduct = new Map<string, number>();
    for (const sz of colorSizes) {
      const pid = colorToProduct.get(sz.productColorId);
      if (!pid) continue;
      orderQtyByProduct.set(
        pid,
        (orderQtyByProduct.get(pid) ?? 0) + sz.quantity,
      );
    }

    const planIdToProductId = new Map(
      allPlansOfProducts.map((p) => [p.id, p.productId]),
    );
    const overallPlannedByProduct = new Map<string, number>();
    const overallPlanCountByProduct = new Map<string, number>();
    for (const pl of allPlansOfProducts) {
      overallPlannedByProduct.set(
        pl.productId,
        (overallPlannedByProduct.get(pl.productId) ?? 0) + pl.plannedQuantity,
      );
      overallPlanCountByProduct.set(
        pl.productId,
        (overallPlanCountByProduct.get(pl.productId) ?? 0) + 1,
      );
    }

    const overallActualByProduct = new Map<string, number>();
    for (const d of allProductDays) {
      const pid = planIdToProductId.get(d.productionPlanId);
      if (!pid) continue;
      overallActualByProduct.set(
        pid,
        (overallActualByProduct.get(pid) ?? 0) + d.actualQuantity,
      );
    }

    const daysByPlan = new Map<string, ProductionPlanDay[]>();
    for (const d of days) {
      const list = daysByPlan.get(d.productionPlanId) ?? [];
      list.push(d);
      daysByPlan.set(d.productionPlanId, list);
    }

    return plans.map((plan) => {
      const product = productById.get(plan.productId);
      const po = product ? poById.get(product.purchaseOrderId) : undefined;
      const ws = wsById.get(plan.workshopId);

      const orderQuantity = orderQtyByProduct.get(plan.productId) ?? 0;
      const totalPlannedAllPlans =
        overallPlannedByProduct.get(plan.productId) ?? plan.plannedQuantity;
      const totalActualAllPlans =
        overallActualByProduct.get(plan.productId) ?? 0;
      const productOverall: ProductOverallView = {
        orderQuantity,
        totalPlannedAllPlans,
        totalActualAllPlans,
        orderCompletionRate:
          orderQuantity > 0
            ? Math.round((totalActualAllPlans / orderQuantity) * 10000) / 100
            : null,
        planCount: overallPlanCountByProduct.get(plan.productId) ?? 1,
      };

      const startDate = toIsoDateString(plan.startDate);
      const endDate = toIsoDateString(plan.endDate);
      const productDeadline = toIsoDateString(product?.deadline);
      const poDeadline = toIsoDateString(po?.deadline);
      const planDays = (daysByPlan.get(plan.id) ?? []).map((d) => ({
        planDate: toIsoDateString(d.planDate) ?? '',
        plannedQuantity: d.plannedQuantity,
        actualQuantity: d.actualQuantity,
        isManualOverride: d.isManualOverride,
      }));

      const computed = this.metricsService.computePlanMetrics(
        {
          planYear: plan.planYear,
          planMonth: plan.planMonth,
          plannedQuantity: plan.plannedQuantity,
          startDate,
          endDate,
          productDeadline,
          poDeadline,
          workshopDailyCapacity: ws?.dailyCapacity ?? 0,
          days: planDays,
          productOverall,
        },
        todayVN,
      );

      const warnings: string[] = [];
      if (po?.status === PoStatus.CANCELLED) warnings.push('PO đã bị hủy');
      if (po?.archivedAt) warnings.push('PO đã lưu trữ');
      if (product?.status === ProductStatus.CANCELLED) {
        warnings.push('Sản phẩm PO đã bị hủy');
      }
      if (ws?.status === RecordStatus.INACTIVE) {
        warnings.push('Xưởng đã ngừng hoạt động');
      }

      return {
        id: plan.id,
        rowVersion: Number(plan.rowVersion),
        productId: plan.productId,
        purchaseOrderId: po?.id ?? product?.purchaseOrderId ?? '',
        poCode: po?.poCode ?? '',
        customerPoCode: po?.customerPoCode ?? null,
        customerName: po?.customerNameSnapshot ?? '',
        poStatus: po?.status ?? '',
        poDeadline,
        productCode: product?.productCode ?? '',
        productName: product?.productName ?? '',
        category: product?.category ?? null,
        productStatus: product?.status ?? '',
        productDeadline,
        workshopId: plan.workshopId,
        workshopCode: ws?.workshopCode ?? '',
        workshopName: ws?.name ?? '',
        workshopDailyCapacity: ws?.dailyCapacity ?? 0,
        workshopStatus: ws?.status ?? '',
        planYear: plan.planYear,
        planMonth: plan.planMonth,
        orderQuantity,
        totalAllocatedAcrossPlans: totalPlannedAllPlans,
        unallocatedOrderQuantity: orderQuantity - totalPlannedAllPlans,
        plannedQuantity: plan.plannedQuantity,
        scheduledQuantity: computed.scheduledQuantity,
        scheduleVariance: computed.scheduleVariance,
        totalActualQuantity: computed.totalActualQuantity,
        daysWithActualCount: computed.daysWithActualCount,
        startDate,
        endDate,
        note: plan.note ?? null,
        actualUnlockUntil: plan.actualUnlockUntil
          ? plan.actualUnlockUntil.toISOString()
          : null,
        isPastActualUnlockedForStaff: Boolean(
          plan.actualUnlockUntil &&
          plan.actualUnlockUntil.getTime() > Date.now(),
        ),
        metrics: computed.metrics,
        warnings,
        days: computed.days,
      };
    });
  }

  async validateCreateReferences(
    productId: string,
    workshopId: string,
  ): Promise<{
    product: PurchaseOrderProduct;
    po: PurchaseOrder;
    workshop: Workshop;
  }> {
    const product = await this.poProductsRepo.findOne({
      where: { id: productId },
    });
    if (!product) {
      throw new NotFoundException({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        message: 'Không tìm thấy sản phẩm trong đơn hàng (PO).',
      });
    }
    if (product.status === ProductStatus.CANCELLED) {
      throw new BadRequestException({
        code: ErrorCode.PRODUCT_CANCELLED,
        message: `Sản phẩm ${product.productCode} đã bị hủy, không thể lên kế hoạch sản xuất.`,
      });
    }

    const po = await this.poRepo.findOne({
      where: { id: product.purchaseOrderId },
    });
    if (!po) {
      throw new NotFoundException({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        message: 'Không tìm thấy đơn hàng (PO) chứa sản phẩm này.',
      });
    }
    if (po.archivedAt) {
      throw new BadRequestException({
        code: ErrorCode.PO_ARCHIVED,
        message: `Đơn hàng ${po.poCode} đã được lưu trữ, không thể lên kế hoạch mới.`,
      });
    }
    if (po.status === PoStatus.DRAFT) {
      throw new BadRequestException({
        code: ErrorCode.PO_DRAFT_NOT_ELIGIBLE,
        message: `Đơn hàng ${po.poCode} đang ở trạng thái Nháp, chưa được phép lên kế hoạch sản xuất.`,
      });
    }
    if (po.status === PoStatus.CANCELLED) {
      throw new BadRequestException({
        code: ErrorCode.PO_CANCELLED,
        message: `Đơn hàng ${po.poCode} đã bị hủy, không thể lên kế hoạch sản xuất.`,
      });
    }

    const workshop = await this.workshopsRepo.findOne({
      where: { id: workshopId },
    });
    if (!workshop) {
      throw new NotFoundException({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        message: 'Không tìm thấy xưởng sản xuất.',
      });
    }
    if (workshop.status !== RecordStatus.ACTIVE) {
      throw new BadRequestException({
        code: ErrorCode.WORKSHOP_INACTIVE,
        message: `Xưởng ${workshop.name} đang ngừng hoạt động, không thể giao kế hoạch mới.`,
      });
    }

    return { product, po, workshop };
  }

  private assertNotPastForNewPlan(
    planYear: number,
    planMonth: number,
    days: PlanDayInputDto[] | undefined,
    todayVN: string,
  ): void {
    const todayParts = parseIsoDateParts(todayVN);
    if (
      planYear < todayParts.year ||
      (planYear === todayParts.year && planMonth < todayParts.month)
    ) {
      throw new BadRequestException({
        code: ErrorCode.PAST_PLAN_PERIOD_NOT_ALLOWED,
        message: `Không được lập kế hoạch mới cho tháng quá khứ (${String(planMonth).padStart(2, '0')}/${planYear}).`,
      });
    }
    if (days?.length) {
      const pastDay = days.find(
        (d) => d.plannedQuantity > 0 && d.planDate < todayVN,
      );
      if (pastDay) {
        throw new BadRequestException({
          code: ErrorCode.PAST_PLAN_PERIOD_NOT_ALLOWED,
          message: `Không được lập kế hoạch mới cho ngày quá khứ (${pastDay.planDate}). Chỉ được lập từ hôm nay (${todayVN}) trở đi.`,
        });
      }
    }
  }

  validateDateBounds(
    planYear: number,
    planMonth: number,
    startDate: string | null,
    endDate: string | null,
    days?: PlanDayInputDto[],
  ): void {
    if (startDate && !isValidIsoDate(startDate)) {
      throw new BadRequestException({
        code: ErrorCode.INVALID_DATE_RANGE,
        message: `Ngày bắt đầu không hợp lệ (${startDate}).`,
      });
    }
    if (endDate && !isValidIsoDate(endDate)) {
      throw new BadRequestException({
        code: ErrorCode.INVALID_DATE_RANGE,
        message: `Ngày kết thúc không hợp lệ (${endDate}).`,
      });
    }
    if (startDate && endDate && endDate < startDate) {
      throw new BadRequestException({
        code: ErrorCode.INVALID_DATE_RANGE,
        message: 'Ngày kết thúc không được nhỏ hơn ngày bắt đầu.',
      });
    }
    if (startDate && !isDateInYearMonth(startDate, planYear, planMonth)) {
      throw new BadRequestException({
        code: ErrorCode.INVALID_DATE_RANGE,
        message: `Ngày bắt đầu (${startDate}) phải nằm trong tháng ${String(planMonth).padStart(2, '0')}/${planYear}.`,
      });
    }
    if (endDate && !isDateInYearMonth(endDate, planYear, planMonth)) {
      throw new BadRequestException({
        code: ErrorCode.INVALID_DATE_RANGE,
        message: `Ngày kết thúc (${endDate}) phải nằm trong tháng ${String(planMonth).padStart(2, '0')}/${planYear}.`,
      });
    }
    if (days?.length) {
      const seenDates = new Set<string>();
      for (const day of days) {
        if (!isDateInYearMonth(day.planDate, planYear, planMonth)) {
          throw new BadRequestException({
            code: ErrorCode.INVALID_DATE_RANGE,
            message: `Ngày ${day.planDate} không hợp lệ hoặc không thuộc tháng ${String(planMonth).padStart(2, '0')}/${planYear}.`,
          });
        }
        if (seenDates.has(day.planDate)) {
          throw new BadRequestException({
            code: ErrorCode.INVALID_DATE_RANGE,
            message: `Ngày ${day.planDate} bị trùng trong danh sách phân bổ.`,
          });
        }
        seenDates.add(day.planDate);
      }
    }
  }

  private resolveInitialDays(
    dto: Pick<
      CreateProductionPlanDto,
      | 'planYear'
      | 'planMonth'
      | 'plannedQuantity'
      | 'startDate'
      | 'endDate'
      | 'distributionMode'
      | 'dailyCapacityLimit'
      | 'days'
    >,
    workshopDailyCapacity: number,
  ): PlanDayInputDto[] {
    if (dto.days && dto.days.length > 0) {
      return dto.days.filter(
        (d) => d.plannedQuantity > 0 || Boolean(d.isManualOverride),
      );
    }
    if (!dto.distributionMode || dto.plannedQuantity <= 0) {
      return [];
    }
    const start =
      dto.startDate ?? getMonthStartDate(dto.planYear, dto.planMonth);
    const end = dto.endDate ?? getMonthEndDate(dto.planYear, dto.planMonth);
    const distributed = generateDistributedDaysInRange(
      dto.plannedQuantity,
      start,
      end,
      dto.distributionMode,
      dto.dailyCapacityLimit ??
        (workshopDailyCapacity > 0 ? workshopDailyCapacity : undefined),
      false,
    );
    return distributed.days
      .filter((d) => d.plannedQuantity > 0)
      .map((d) => ({
        planDate: d.planDate,
        plannedQuantity: d.plannedQuantity,
        isManualOverride: false,
      }));
  }

  private async upsertPlanDaysPreservingActuals(
    manager: EntityManager,
    planId: string,
    incomingDays: PlanDayInputDto[],
    resetOmittedPlannedToZero: boolean,
  ): Promise<EntityFieldChange[]> {
    const dayRepo = manager.getRepository(ProductionPlanDay);
    const existingDays = await dayRepo.find({
      where: { productionPlanId: planId },
    });
    const byDate = new Map(
      existingDays.map((d) => [toIsoDateString(d.planDate) ?? '', d]),
    );
    const incomingMap = new Map(incomingDays.map((d) => [d.planDate, d]));

    const changes: EntityFieldChange[] = [];
    const toSave: ProductionPlanDay[] = [];
    const toDeleteIds: string[] = [];

    for (const [dateStr, incoming] of incomingMap.entries()) {
      const existing = byDate.get(dateStr);
      if (existing) {
        let dirty = false;
        if (existing.plannedQuantity !== incoming.plannedQuantity) {
          changes.push({
            fieldName: `${dateStr}::plannedQuantityDay`,
            oldValue: existing.plannedQuantity,
            newValue: incoming.plannedQuantity,
          });
          existing.plannedQuantity = incoming.plannedQuantity;
          dirty = true;
        }
        const nextOverride =
          incoming.isManualOverride !== undefined
            ? incoming.isManualOverride
            : existing.isManualOverride;
        if (existing.isManualOverride !== nextOverride) {
          changes.push({
            fieldName: `${dateStr}::isManualOverrideDay`,
            oldValue: existing.isManualOverride,
            newValue: nextOverride,
          });
          existing.isManualOverride = nextOverride;
          dirty = true;
        }
        if (dirty) toSave.push(existing);
      } else if (
        incoming.plannedQuantity > 0 ||
        Boolean(incoming.isManualOverride)
      ) {
        changes.push({
          fieldName: `${dateStr}::plannedQuantityDay`,
          oldValue: 0,
          newValue: incoming.plannedQuantity,
        });
        toSave.push(
          dayRepo.create({
            productionPlanId: planId,
            planDate: dateStr,
            plannedQuantity: incoming.plannedQuantity,
            actualQuantity: 0,
            isManualOverride: Boolean(incoming.isManualOverride),
          }),
        );
      }
    }

    if (resetOmittedPlannedToZero) {
      for (const [dateStr, existing] of byDate.entries()) {
        if (incomingMap.has(dateStr)) continue;
        if (existing.actualQuantity > 0) {
          if (existing.plannedQuantity !== 0 || existing.isManualOverride) {
            changes.push({
              fieldName: `${dateStr}::plannedQuantityDay`,
              oldValue: existing.plannedQuantity,
              newValue: 0,
            });
            existing.plannedQuantity = 0;
            existing.isManualOverride = false;
            toSave.push(existing);
          }
        } else {
          if (existing.plannedQuantity > 0) {
            changes.push({
              fieldName: `${dateStr}::plannedQuantityDay`,
              oldValue: existing.plannedQuantity,
              newValue: 0,
            });
          }
          toDeleteIds.push(existing.id);
        }
      }
    }

    if (toSave.length > 0) {
      await dayRepo.save(toSave);
    }
    if (toDeleteIds.length > 0) {
      await dayRepo.delete({ id: In(toDeleteIds), actualQuantity: 0 });
    }

    return changes;
  }

  async buildPlanTargetLabel(plan: ProductionPlan): Promise<string> {
    const [product, workshop] = await Promise.all([
      this.poProductsRepo.findOne({ where: { id: plan.productId } }),
      this.workshopsRepo.findOne({ where: { id: plan.workshopId } }),
    ]);
    const po = product
      ? await this.poRepo.findOne({ where: { id: product.purchaseOrderId } })
      : null;
    const period = `${String(plan.planMonth).padStart(2, '0')}/${plan.planYear}`;
    return `${po?.poCode ?? 'PO'} / ${product?.productCode ?? plan.productId} — ${workshop?.name ?? plan.workshopId} (${period})`;
  }
}
