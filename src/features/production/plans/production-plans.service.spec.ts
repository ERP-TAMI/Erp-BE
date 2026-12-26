import { BadRequestException, ConflictException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  PoStatus,
  ProductStatus,
  RecordStatus,
} from '../../../common/enums/database.enums';
import { ErrorCode } from '../../../common/enums/error-code.enum';
import { PurchaseOrderMode } from '../../../common/enums/purchase-order-mode.enum';
import { AuditService } from '../../audit/audit.service';
import { RequestUser } from '../../auth/jwt-payload.type';
import { ProductionPlanMetricsService } from './production-plan-metrics.service';
import { ProductionPlansPolicy } from './production-plans.policy';
import { ProductionPlansService } from './production-plans.service';
import { ProductionPlansSseService } from './production-plans-sse.service';

describe('ProductionPlansService (PO eligibility & 2-step delete guard)', () => {
  const actor: RequestUser = {
    id: 'tpkh-1',
    email: 'tpkh@tami.vn',
    roleCode: 'TPKH',
    permissions: ['production_plans.manage', 'production_plans.view'],
    purchaseOrderMode: PurchaseOrderMode.FULL_ACCESS,
  };

  function makeService(overrides: {
    po?: Record<string, unknown> | null;
    product?: Record<string, unknown> | null;
    workshop?: Record<string, unknown> | null;
    plan?: Record<string, unknown> | null;
    days?: Array<Record<string, unknown>>;
  }) {
    const mockDelete = jest.fn().mockResolvedValue({});
    const mockPlanRepo = {
      findOne: jest.fn().mockResolvedValue(overrides.plan ?? null),
      delete: mockDelete,
    };
    const mockDayRepo = {
      find: jest.fn().mockResolvedValue(overrides.days ?? []),
    };
    const mockManager = {
      getRepository: jest.fn((entity: { name?: string }) =>
        entity?.name === 'ProductionPlanDay' ? mockDayRepo : mockPlanRepo,
      ),
    };
    const dataSource = {
      transaction: jest.fn(async (cb: (m: unknown) => Promise<unknown>) =>
        cb(mockManager),
      ),
    } as unknown as DataSource;

    const plansRepo = {
      findOne: jest.fn().mockResolvedValue(overrides.plan ?? null),
    };
    const daysRepo = {
      find: jest.fn().mockResolvedValue(overrides.days ?? []),
    };
    const poRepo = {
      findOne: jest.fn().mockResolvedValue(overrides.po ?? null),
    };
    const poProductsRepo = {
      findOne: jest.fn().mockResolvedValue(overrides.product ?? null),
    };
    const workshopsRepo = {
      findOne: jest.fn().mockResolvedValue(overrides.workshop ?? null),
    };
    const auditService = {
      recordEntityChange: jest.fn().mockResolvedValue(undefined),
    } as unknown as AuditService;
    const sseService = {
      emitPlanEvent: jest.fn().mockResolvedValue(undefined),
    } as unknown as ProductionPlansSseService;

    const service = new ProductionPlansService(
      dataSource,
      plansRepo as never,
      daysRepo as never,
      poRepo as never,
      poProductsRepo as never,
      { find: jest.fn() } as never,
      { find: jest.fn() } as never,
      workshopsRepo as never,
      new ProductionPlansPolicy({ find: jest.fn() } as never),
      new ProductionPlanMetricsService(),
      auditService,
      sseService,
    );

    return { service, auditService, sseService, mockDelete };
  }

  it('rejects creating a plan when PurchaseOrder is DRAFT (Nháp)', async () => {
    const { service } = makeService({
      product: {
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        productCode: 'A01',
        status: ProductStatus.DRAFT,
      },
      po: {
        id: 'po-1',
        poCode: 'PO-001',
        status: PoStatus.DRAFT,
        archivedAt: null,
      },
      workshop: { id: 'ws-1', name: 'AS1', status: RecordStatus.ACTIVE },
    });

    await expect(
      service.validateCreateReferences('prod-1', 'ws-1'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: ErrorCode.PO_DRAFT_NOT_ELIGIBLE,
      }),
    });
  });

  it('allows ProductStatus.DRAFT when PurchaseOrder is IN_PROGRESS', async () => {
    const { service } = makeService({
      product: {
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        productCode: 'A01',
        status: ProductStatus.DRAFT,
      },
      po: {
        id: 'po-1',
        poCode: 'PO-001',
        status: PoStatus.IN_PROGRESS,
        archivedAt: null,
      },
      workshop: { id: 'ws-1', name: 'AS1', status: RecordStatus.ACTIVE },
    });

    const refs = await service.validateCreateReferences('prod-1', 'ws-1');
    expect(refs.po.poCode).toBe('PO-001');
  });

  it('returns 409 PLAN_HAS_ACTUAL_PRODUCTION when deleting a plan with actuals without force=true', async () => {
    const { service, mockDelete } = makeService({
      plan: {
        id: 'plan-1',
        productId: 'prod-1',
        workshopId: 'ws-1',
        planYear: 2026,
        planMonth: 4,
        plannedQuantity: 400,
      },
      days: [
        { planDate: '2026-04-06', actualQuantity: 120 },
        { planDate: '2026-04-07', actualQuantity: 200 },
      ],
      workshop: { id: 'ws-1', workshopCode: 'AS1', name: 'Xưởng AS1' },
      product: { id: 'prod-1', productCode: 'A01', productName: 'Áo thun' },
    });

    await expect(service.remove('plan-1', false, actor)).rejects.toThrow(
      ConflictException,
    );
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('records full actual snapshot to AuditService and deletes when force=true', async () => {
    const { service, auditService, sseService, mockDelete } = makeService({
      plan: {
        id: 'plan-1',
        productId: 'prod-1',
        workshopId: 'ws-1',
        planYear: 2026,
        planMonth: 4,
        plannedQuantity: 400,
      },
      days: [
        { planDate: '2026-04-06', actualQuantity: 120 },
        { planDate: '2026-04-07', actualQuantity: 200 },
      ],
      workshop: { id: 'ws-1', workshopCode: 'AS1', name: 'Xưởng AS1' },
      product: {
        id: 'prod-1',
        purchaseOrderId: 'po-1',
        productCode: 'A01',
        productName: 'Áo thun',
      },
      po: { id: 'po-1', poCode: 'PO-001' },
    });

    const res = await service.remove('plan-1', true, actor);
    expect(res).toEqual({
      deletedId: 'plan-1',
      hadActualProduction: true,
      deletedActualTotal: 320,
    });
    expect(auditService.recordEntityChange).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        aggregateType: 'ProductionPlan',
        changes: expect.arrayContaining([
          expect.objectContaining({
            fieldName: 'deletedActualTotal',
            oldValue: 320,
          }),
          expect.objectContaining({
            fieldName: '2026-04-06::actualQuantityDay',
            oldValue: 120,
          }),
        ]),
      }),
    );
    expect(mockDelete).toHaveBeenCalledWith({ id: 'plan-1' });
    expect(sseService.emitPlanEvent).toHaveBeenCalled();
  });

  it('rejects endDate < startDate in validateDateBounds', () => {
    const { service } = makeService({});
    expect(() =>
      service.validateDateBounds(2026, 4, '2026-04-20', '2026-04-10'),
    ).toThrow(BadRequestException);
  });
});
