import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { PurchaseOrderMode } from '../../../common/enums/purchase-order-mode.enum';
import { RequestUser } from '../../auth/jwt-payload.type';
import { UserWorkshop } from '../entities/UserWorkshop.entity';
import {
  PRODUCTION_PLAN_PERMISSIONS,
  ProductionPlansPolicy,
} from './production-plans.policy';

describe('ProductionPlansPolicy (RBAC + NVKH Workshop Scoping)', () => {
  let userWorkshopsRepo: jest.Mocked<Pick<Repository<UserWorkshop>, 'find'>>;
  let policy: ProductionPlansPolicy;

  const makeUser = (roleCode: string, permissions: string[]): RequestUser => ({
    id: 'user-1',
    email: 'test@tami.vn',
    roleCode,
    permissions,
    purchaseOrderMode: PurchaseOrderMode.FULL_ACCESS,
  });

  beforeEach(() => {
    userWorkshopsRepo = { find: jest.fn() };
    policy = new ProductionPlansPolicy(
      userWorkshopsRepo as unknown as Repository<UserWorkshop>,
    );
  });

  it('grants ALL scope to TPKH and SA without querying user_workshops', async () => {
    const tpkhScope = await policy.resolveWorkshopScope(
      makeUser('TPKH', [PRODUCTION_PLAN_PERMISSIONS.VIEW]),
    );
    const saScope = await policy.resolveWorkshopScope(makeUser('SA', []));

    expect(tpkhScope).toEqual({ mode: 'ALL' });
    expect(saScope).toEqual({ mode: 'ALL' });
    expect(userWorkshopsRepo.find).not.toHaveBeenCalled();
  });

  it('scopes NVKH strictly to workshops assigned in user_workshops (5 of 15)', async () => {
    userWorkshopsRepo.find.mockResolvedValue([
      { workshopId: 'w-1' } as UserWorkshop,
      { workshopId: 'w-2' } as UserWorkshop,
      { workshopId: 'w-3' } as UserWorkshop,
      { workshopId: 'w-4' } as UserWorkshop,
      { workshopId: 'w-5' } as UserWorkshop,
    ]);

    const scope = await policy.resolveWorkshopScope(
      makeUser('NVKH', [
        PRODUCTION_PLAN_PERMISSIONS.VIEW,
        PRODUCTION_PLAN_PERMISSIONS.ACTUALS_UPDATE,
      ]),
    );

    expect(scope).toEqual({
      mode: 'SCOPED',
      workshopIds: ['w-1', 'w-2', 'w-3', 'w-4', 'w-5'],
    });
    expect(() => policy.assertWorkshopAccess(scope, 'w-3')).not.toThrow();
    expect(() => policy.assertWorkshopAccess(scope, 'w-6')).toThrow(
      ForbiddenException,
    );
  });

  it('allows NVKH today and yesterday, blocks older past dates unless unlocked, and blocks future', () => {
    const nvkh = makeUser('NVKH', [PRODUCTION_PLAN_PERMISSIONS.ACTUALS_UPDATE]);
    // Hôm nay & hôm qua hợp lệ
    expect(() =>
      policy.assertActualDateAllowed(nvkh, '2026-04-12', '2026-04-12'),
    ).not.toThrow();
    expect(() =>
      policy.assertActualDateAllowed(nvkh, '2026-04-11', '2026-04-12'),
    ).not.toThrow();
    // Trước hôm qua bị khóa nếu TPKH chưa mở khóa
    expect(() =>
      policy.assertActualDateAllowed(nvkh, '2026-04-10', '2026-04-12', null),
    ).toThrow(BadRequestException);
    // Được phép chấm bù nếu TPKH/SA đã mở khóa (actualUnlockUntil còn hiệu lực)
    const futureUnlock = new Date(Date.now() + 3600 * 1000);
    expect(() =>
      policy.assertActualDateAllowed(
        nvkh,
        '2026-04-10',
        '2026-04-12',
        futureUnlock,
      ),
    ).not.toThrow();
    // Ngày tương lai luôn bị chặn với NVKH
    expect(() =>
      policy.assertActualDateAllowed(
        nvkh,
        '2026-04-13',
        '2026-04-12',
        futureUnlock,
      ),
    ).toThrow(BadRequestException);
  });

  it('allows TPKH and SA to edit any actual date', () => {
    const tpkh = makeUser('TPKH', [PRODUCTION_PLAN_PERMISSIONS.ACTUALS_UPDATE]);
    expect(() =>
      policy.assertActualDateAllowed(tpkh, '2026-04-20', '2026-04-12'),
    ).not.toThrow();
  });
});
