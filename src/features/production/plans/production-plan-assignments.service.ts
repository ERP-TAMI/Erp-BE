import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import {
  AuditEventType,
  RecordStatus,
} from '../../../common/enums/database.enums';
import { ErrorCode } from '../../../common/enums/error-code.enum';
import { AuditService } from '../../audit/audit.service';
import { RequestUser } from '../../auth/jwt-payload.type';
import { Role } from '../../auth/entities/Role.entity';
import { User } from '../../auth/entities/User.entity';
import { UserRole } from '../../auth/entities/UserRole.entity';
import { Workshop } from '../../master-data/entities/Workshop.entity';
import { UserWorkshop } from '../entities/UserWorkshop.entity';
import {
  QueryWorkshopAssignmentsDto,
  UpdateWorkshopAssignmentsDto,
} from './dto';
import { ProductionPlansSseService } from './production-plans-sse.service';

export type StaffWorkshopAssignmentView = {
  userId: string;
  fullName: string;
  email: string;
  status: string;
  assignedWorkshopIds: string[];
  assignedWorkshops: Array<{
    id: string;
    workshopCode: string;
    name: string;
    dailyCapacity: number;
    status: string;
  }>;
  assignedCount: number;
};

export type WorkshopAssignmentsListResponse = {
  totalActiveWorkshops: number;
  workshops: Array<{
    id: string;
    workshopCode: string;
    name: string;
    dailyCapacity: number;
    status: string;
  }>;
  staff: StaffWorkshopAssignmentView[];
};

@Injectable()
export class ProductionPlanAssignmentsService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(UserWorkshop)
    private readonly userWorkshops: Repository<UserWorkshop>,
    @InjectRepository(Workshop)
    private readonly workshops: Repository<Workshop>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @InjectRepository(UserRole)
    private readonly userRoles: Repository<UserRole>,
    @InjectRepository(Role)
    private readonly roles: Repository<Role>,
    private readonly auditService: AuditService,
    private readonly sseService: ProductionPlansSseService,
  ) {}

  async listAssignments(
    query: QueryWorkshopAssignmentsDto,
  ): Promise<WorkshopAssignmentsListResponse> {
    const allWorkshops = await this.workshops.find({
      order: { workshopCode: 'ASC', name: 'ASC' },
    });
    const activeWorkshops = allWorkshops.filter(
      (ws) => ws.status === RecordStatus.ACTIVE,
    );
    const workshopById = new Map(allWorkshops.map((ws) => [ws.id, ws]));

    const nvkhRole = await this.roles.findOne({ where: { code: 'NVKH' } });
    if (!nvkhRole) {
      return {
        totalActiveWorkshops: activeWorkshops.length,
        workshops: activeWorkshops.map((ws) => ({
          id: ws.id,
          workshopCode: ws.workshopCode,
          name: ws.name,
          dailyCapacity: ws.dailyCapacity,
          status: ws.status,
        })),
        staff: [],
      };
    }

    const nvkhRoleLinks = await this.userRoles.find({
      where: { roleId: nvkhRole.id },
      select: ['userId'],
    });
    const nvkhUserIds = nvkhRoleLinks.map((row) => row.userId);

    const nvkhUsers =
      nvkhUserIds.length === 0
        ? []
        : await this.users.find({
            where: { id: In(nvkhUserIds) },
            order: { fullName: 'ASC', email: 'ASC' },
          });

    const assignments =
      nvkhUserIds.length === 0
        ? []
        : await this.userWorkshops.find({
            where: { userId: In(nvkhUserIds) },
          });

    const workshopIdsByUser = new Map<string, string[]>();
    for (const row of assignments) {
      const list = workshopIdsByUser.get(row.userId) ?? [];
      list.push(row.workshopId);
      workshopIdsByUser.set(row.userId, list);
    }

    const searchTerm = query.search?.trim().toLowerCase() ?? '';
    const staff: StaffWorkshopAssignmentView[] = nvkhUsers
      .map((u) => {
        const assignedIds = (workshopIdsByUser.get(u.id) ?? []).filter((id) =>
          workshopById.has(id),
        );
        const assignedWorkshops = assignedIds
          .map((id) => workshopById.get(id)!)
          .sort((a, b) => a.workshopCode.localeCompare(b.workshopCode))
          .map((ws) => ({
            id: ws.id,
            workshopCode: ws.workshopCode,
            name: ws.name,
            dailyCapacity: ws.dailyCapacity,
            status: ws.status,
          }));
        return {
          userId: u.id,
          fullName: u.fullName,
          email: u.email,
          status: u.status,
          assignedWorkshopIds: assignedWorkshops.map((ws) => ws.id),
          assignedWorkshops,
          assignedCount: assignedWorkshops.length,
        };
      })
      .filter((item) => {
        if (searchTerm) {
          const matches =
            item.fullName.toLowerCase().includes(searchTerm) ||
            item.email.toLowerCase().includes(searchTerm);
          if (!matches) return false;
        }
        if (query.workshopId) {
          return item.assignedWorkshopIds.includes(query.workshopId);
        }
        return true;
      });

    return {
      totalActiveWorkshops: activeWorkshops.length,
      workshops: activeWorkshops.map((ws) => ({
        id: ws.id,
        workshopCode: ws.workshopCode,
        name: ws.name,
        dailyCapacity: ws.dailyCapacity,
        status: ws.status,
      })),
      staff,
    };
  }

  async replaceUserWorkshops(
    userId: string,
    dto: UpdateWorkshopAssignmentsDto,
    actor: RequestUser,
  ): Promise<StaffWorkshopAssignmentView> {
    const user = await this.users.findOne({ where: { id: userId } });
    if (!user) {
      throw new NotFoundException({
        code: ErrorCode.USER_NOT_FOUND,
        message: 'Không tìm thấy tài khoản nhân viên.',
      });
    }

    const roleRows = await this.dataSource.query<Array<{ code: string }>>(
      `SELECT r.code
       FROM user_roles ur
       INNER JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = $1`,
      [userId],
    );
    const roleCode = roleRows[0]?.code?.toUpperCase() ?? '';
    if (roleCode !== 'NVKH') {
      throw new BadRequestException({
        code: ErrorCode.TARGET_USER_NOT_NVKH,
        message:
          'Chỉ áp dụng phân công phạm vi xưởng cho tài khoản vai trò Nhân viên Kế hoạch (NVKH).',
      });
    }

    const uniqueWorkshopIds = [...new Set(dto.workshopIds)];
    const targetWorkshops =
      uniqueWorkshopIds.length === 0
        ? []
        : await this.workshops.find({
            where: { id: In(uniqueWorkshopIds) },
            order: { workshopCode: 'ASC' },
          });

    if (targetWorkshops.length !== uniqueWorkshopIds.length) {
      throw new BadRequestException({
        code: ErrorCode.RESOURCE_NOT_FOUND,
        message: 'Một hoặc nhiều xưởng được chọn không tồn tại.',
      });
    }

    const previousRows = await this.userWorkshops.find({ where: { userId } });
    const previousIds = previousRows.map((row) => row.workshopId);
    const previousWorkshops =
      previousIds.length === 0
        ? []
        : await this.workshops.find({
            where: { id: In(previousIds) },
            order: { workshopCode: 'ASC' },
          });

    await this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(UserWorkshop);
      await repo.delete({ userId });

      if (uniqueWorkshopIds.length > 0) {
        const now = new Date();
        await repo.save(
          uniqueWorkshopIds.map((workshopId) =>
            repo.create({
              userId,
              workshopId,
              assignedBy: actor.id,
              createdAt: now,
            }),
          ),
        );
      }

      const oldNames = previousWorkshops
        .map((ws) => `${ws.workshopCode} - ${ws.name}`)
        .join(', ');
      const newNames = targetWorkshops
        .map((ws) => `${ws.workshopCode} - ${ws.name}`)
        .join(', ');

      await this.auditService.recordEntityChange(manager, {
        aggregateType: 'UserWorkshopAssignment',
        aggregateId: userId,
        actorId: actor.id,
        actorRole: actor.roleCode,
        targetLabel: `${user.fullName} (${user.email})`,
        eventType: AuditEventType.UPDATED,
        reason:
          dto.reason?.trim() ||
          `Cập nhật phân công xưởng cho NVKH (${targetWorkshops.length} xưởng)`,
        changes: [
          {
            fieldName: 'workshopNames',
            oldValue: oldNames || '(Chưa phân công)',
            newValue: newNames || '(Chưa phân công)',
          },
        ],
      });
    });

    this.sseService.emitScopeUpdated(userId, uniqueWorkshopIds, actor.id);

    return {
      userId: user.id,
      fullName: user.fullName,
      email: user.email,
      status: user.status,
      assignedWorkshopIds: targetWorkshops.map((ws) => ws.id),
      assignedWorkshops: targetWorkshops.map((ws) => ({
        id: ws.id,
        workshopCode: ws.workshopCode,
        name: ws.name,
        dailyCapacity: ws.dailyCapacity,
        status: ws.status,
      })),
      assignedCount: targetWorkshops.length,
    };
  }
}
