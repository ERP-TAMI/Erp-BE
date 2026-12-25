import { MigrationInterface, QueryRunner } from 'typeorm';

const PERMISSIONS = [
  {
    code: 'production_plans.view',
    description: 'Xem Kế hoạch Sản xuất theo phạm vi xưởng được phân quyền',
  },
  {
    code: 'production_plans.manage',
    description:
      'Tạo, sửa, xóa kế hoạch sản xuất, điều phối động, chuyển xưởng và nhập Excel',
  },
  {
    code: 'production_plans.actuals.update',
    description:
      'Nhập và cập nhật sản lượng thực tế hàng ngày theo xưởng phụ trách',
  },
  {
    code: 'production_plans.export',
    description: 'Xuất báo cáo Excel Kế hoạch Sản xuất theo phạm vi xưởng',
  },
  {
    code: 'production_plans.assignments.manage',
    description:
      'Phân công danh sách xưởng phụ trách cho Nhân viên Kế hoạch (NVKH)',
  },
];

const ROLE_PERMISSIONS: Record<string, string[]> = {
  SA: [
    'production_plans.view',
    'production_plans.manage',
    'production_plans.actuals.update',
    'production_plans.export',
    'production_plans.assignments.manage',
  ],
  TPKH: [
    'production_plans.view',
    'production_plans.manage',
    'production_plans.actuals.update',
    'production_plans.export',
    'production_plans.assignments.manage',
  ],
  NVKH: [
    'production_plans.view',
    'production_plans.actuals.update',
    'production_plans.export',
  ],
  DIRECTOR: ['production_plans.view', 'production_plans.export'],
  ACCOUNTING: ['production_plans.view', 'production_plans.export'],
  RD: ['production_plans.view'],
};

export class AddProductionPlanPermissions1740000000054 implements MigrationInterface {
  name = 'AddProductionPlanPermissions1740000000054';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const permission of PERMISSIONS) {
      await queryRunner.query(
        `INSERT INTO permissions (code, description)
         VALUES ($1, $2)
         ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description`,
        [permission.code, permission.description],
      );
    }

    for (const [roleCode, codes] of Object.entries(ROLE_PERMISSIONS)) {
      for (const permissionCode of codes) {
        await queryRunner.query(
          `INSERT INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id
           FROM roles r CROSS JOIN permissions p
           WHERE r.code = $1 AND p.code = $2
           ON CONFLICT (role_id, permission_id) DO NOTHING`,
          [roleCode, permissionCode],
        );
      }
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM role_permissions rp
       USING roles r, permissions p
       WHERE rp.role_id = r.id AND rp.permission_id = p.id
         AND r.code = ANY($1) AND p.code = ANY($2)`,
      [Object.keys(ROLE_PERMISSIONS), PERMISSIONS.map((p) => p.code)],
    );
    await queryRunner.query(`DELETE FROM permissions WHERE code = ANY($1)`, [
      PERMISSIONS.map((p) => p.code),
    ]);
  }
}
