import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { AuditEventType } from '../../common/enums/database.enums';
import { AuditEvent, AuditEventChange, HttpAuditLog } from './entities';
import { QueryHttpAuditLogsDto } from './dto/query-http-audit-logs.dto';
import { QueryEntityHistoryDto } from './dto/query-entity-history.dto';
import { EntityFieldChange } from './entity-diff.util';
import {
  canViewSensitiveFields,
  getFieldLabel,
  getFieldValueLabel,
  getHistoryViewPermission,
  isHistoryViewSupported,
  isHiddenField,
  isSensitiveField,
  splitBulkFieldName,
} from './entity-audit.config';
import { User } from '../auth/entities/User.entity';
import {
  ACCOUNT_ACTIONS,
  ACTION_LABELS,
  RESOURCE_LABELS,
  RESOURCE_NAME_LOOKUPS,
  ResourceRef,
  classifyHttpRequest,
  extractNameFromBody,
} from './http-audit-classifier';

const SENSITIVE_MASK = '***';

function fitColumn<T extends string | null>(value: T, maxLength: number): T {
  return (
    typeof value === 'string' && value.length > maxLength
      ? value.slice(0, maxLength)
      : value
  ) as T;
}

/** Chỉ dịch khi giá trị là string (enum/mã nội bộ) — number/boolean/object
 * (VD sizeData, isGroup) giữ nguyên, FE tự format theo kiểu dữ liệu. */
function translateFieldValue(
  aggregateType: string,
  fieldName: string,
  value: unknown,
): unknown {
  if (typeof value !== 'string') return value;
  return getFieldValueLabel(aggregateType, fieldName, value);
}

const REASON_REQUIRED_EVENT_TYPES = new Set<AuditEventType>([
  AuditEventType.UPDATED,
  AuditEventType.DELETED,
  AuditEventType.STATUS_CHANGED,
  AuditEventType.APPROVED,
  AuditEventType.REJECTED,
  AuditEventType.ROLE_CHANGED,
]);

/** 1 dòng nhật ký hệ thống đã được diễn giải cho người đọc: hành động, loại
 * và tên đối tượng bằng tiếng Việt thay vì method/path thô. */
export type HttpAuditLogView = HttpAuditLog & {
  actionLabel: string | null;
  resourceLabel: string | null;
  /** Tên đối tượng bị tác động (VD tên công đoạn, tên tệp vừa tải lên). */
  targetName: string | null;
  /** Tên đối tượng cha ngoài cùng (VD tên Mẫu Fit chứa công đoạn đó). */
  contextLabel: string | null;
  contextName: string | null;
};

export type PaginatedHttpAuditLogs = {
  items: HttpAuditLogView[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
};

type AuditChangeInput = {
  fieldName: string;
  oldValue: unknown;
  newValue: unknown;
};

type UserAuditInput = {
  actorId: string;
  actorRole: string;
  targetId: string;
  targetLabel: string;
  eventType: AuditEventType;
  reason?: string;
  changes: AuditChangeInput[];
};

export type HttpAuditInput = {
  occurredAt: Date;
  method: string;
  path: string;
  statusCode: number | null;
  durationMs: number | null;
  actorUserId: string | null;
  actorIdentifier: string | null;
  actorRole: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  requestId: string | null;
  queryParams: Record<string, unknown> | null;
  requestBody: Record<string, unknown> | null;
  errorMessage: string | null;
  action: string | null;
  resourceType: string | null;
  resourceId: string | null;
};

export type EntityAuditInput = {
  aggregateType: string;
  aggregateId: string;
  parentId?: string;
  actorId: string;
  actorRole: string;
  targetLabel?: string;
  eventType: AuditEventType;
  reason?: string;
  changes: EntityFieldChange[];
};

export type EntityHistoryChange = {
  fieldName: string;
  fieldLabel: string;
  /** Chỉ có ở các entry đến từ 1 lần lưu hàng loạt — tên dòng (VD "Cắt vải")
   * mà field này thuộc về, để FE nhóm hiển thị theo dòng thay vì 1 danh sách
   * phẳng lặp lại tên dòng ở mỗi field. */
  groupLabel?: string;
  oldValue: unknown;
  newValue: unknown;
};

export type EntityHistoryEvent = {
  id: string;
  occurredAt: Date;
  eventType: AuditEventType;
  actorUserId: string | null;
  actorName: string | null;
  actorRole: string | null;
  targetLabel: string | null;
  reason: string | null;
  changes: EntityHistoryChange[];
};

export type PaginatedEntityHistory = {
  items: EntityHistoryEvent[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
};

@Injectable()
export class AuditService {
  constructor(
    @InjectRepository(HttpAuditLog)
    private readonly httpAuditLogs: Repository<HttpAuditLog>,
    @InjectRepository(AuditEvent)
    private readonly auditEvents: Repository<AuditEvent>,
    @InjectRepository(AuditEventChange)
    private readonly auditEventChanges: Repository<AuditEventChange>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
  ) {}

  async recordHttpRequest(input: HttpAuditInput): Promise<void> {
    // Cắt cho vừa độ dài cột: User-Agent/đường dẫn/email (lấy thẳng từ body
    // khi đăng nhập) do client tự gửi — quá dài thì insert lỗi và thao tác đó
    // biến mất khỏi nhật ký, tức là ai cũng tự giấu được hành động của mình.
    await this.httpAuditLogs.save(
      this.httpAuditLogs.create({
        ...input,
        method: fitColumn(input.method, 10),
        path: fitColumn(input.path, 1000),
        actorIdentifier: fitColumn(input.actorIdentifier, 255),
        actorRole: fitColumn(input.actorRole, 30),
        ipAddress: fitColumn(input.ipAddress, 64),
        userAgent: fitColumn(input.userAgent, 500),
        requestId: fitColumn(input.requestId, 100),
        action: fitColumn(input.action, 40),
        resourceType: fitColumn(input.resourceType, 40),
        resourceId: fitColumn(input.resourceId, 64),
      }),
    );
  }

  async findHttpAuditLogs(
    query: QueryHttpAuditLogsDto,
  ): Promise<PaginatedHttpAuditLogs> {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.max(1, Math.min(100, query.limit ?? 20));
    const skip = (page - 1) * limit;

    const qb = this.httpAuditLogs.createQueryBuilder('log');
    if (query.action) {
      qb.andWhere('log.action = :action', { action: query.action });
    }
    if (query.method) {
      qb.andWhere('log.method = :method', {
        method: query.method.toUpperCase(),
      });
    }
    if (query.path) {
      qb.andWhere('log.path ILIKE :path', { path: `%${query.path}%` });
    }
    if (query.actorUserId) {
      qb.andWhere('log.actorUserId = :actorUserId', {
        actorUserId: query.actorUserId,
      });
    }
    if (query.actorIdentifier) {
      qb.andWhere('log.actorIdentifier ILIKE :actorIdentifier', {
        actorIdentifier: `%${query.actorIdentifier}%`,
      });
    }
    if (query.from) {
      qb.andWhere('log.occurredAt >= :from', { from: new Date(query.from) });
    }
    if (query.to) {
      qb.andWhere('log.occurredAt <= :to', { to: new Date(query.to) });
    }
    qb.orderBy('log.occurredAt', 'DESC').addOrderBy('log.id', 'DESC');
    qb.skip(skip).take(limit);

    const [rows, total] = await qb.getManyAndCount();
    return {
      items: await this.describeHttpAuditLogs(rows),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 0,
    };
  }

  /** Gắn nhãn hành động/đối tượng và tra tên đối tượng (theo lô, 1 query mỗi
   * loại) để trang nhật ký hiện "Cập nhật · Mẫu Fit · Ribbed Tank Top" thay vì
   * "PATCH /styles/ca49c0c4-...". */
  private async describeHttpAuditLogs(
    rows: HttpAuditLog[],
  ): Promise<HttpAuditLogView[]> {
    const classified = rows.map((row) =>
      classifyHttpRequest(row.method, row.path, row.statusCode),
    );

    const idsByType = new Map<string, Set<string>>();
    const addRef = (ref: ResourceRef | null | undefined) => {
      if (
        !ref?.id ||
        !Object.prototype.hasOwnProperty.call(RESOURCE_NAME_LOOKUPS, ref.type)
      )
        return;
      if (!idsByType.has(ref.type)) idsByType.set(ref.type, new Set());
      idsByType.get(ref.type)!.add(ref.id);
    };
    for (const item of classified) {
      addRef(item.resource);
      addRef(item.ancestors[0]);
    }

    const nameByTypeAndId = new Map<string, string>();
    for (const [type, ids] of idsByType) {
      const { table, column } = RESOURCE_NAME_LOOKUPS[type];
      const found: { id: string; name: string | null }[] =
        await this.httpAuditLogs.query(
          `SELECT id::text AS id, ${column} AS name FROM ${table} WHERE id = ANY($1::uuid[])`,
          [[...ids]],
        );
      for (const { id, name } of found) {
        if (name) nameByTypeAndId.set(`${type}:${id}`, name);
      }
    }
    const nameOf = (ref: ResourceRef | null | undefined) =>
      ref?.id ? (nameByTypeAndId.get(`${ref.type}:${ref.id}`) ?? null) : null;

    // Lúc đăng nhập request chưa có req.user nên actorRole trống — tra lại
    // theo email để dòng đăng nhập vẫn hiện đúng vai trò và tên người dùng.
    const emails = [
      ...new Set(
        rows
          .map((row) => row.actorIdentifier?.toLowerCase())
          .filter((email): email is string => Boolean(email)),
      ),
    ];
    const userByEmail = new Map<
      string,
      { fullName: string | null; roleCode: string | null }
    >();
    if (emails.length > 0) {
      const users: {
        email: string;
        full_name: string | null;
        role_code: string | null;
      }[] = await this.httpAuditLogs.query(
        `SELECT lower(u.email) AS email, u.full_name, r.code AS role_code
           FROM users u
           LEFT JOIN user_roles ur ON ur.user_id = u.id
           LEFT JOIN roles r ON r.id = ur.role_id
          WHERE lower(u.email) = ANY($1)`,
        [emails],
      );
      for (const user of users) {
        userByEmail.set(user.email, {
          fullName: user.full_name,
          roleCode: user.role_code,
        });
      }
    }

    return rows.map((row, index) => {
      const { action, resource, ancestors } = classified[index];
      const context = ancestors[0] ?? null;
      const user = row.actorIdentifier
        ? userByEmail.get(row.actorIdentifier.toLowerCase())
        : undefined;
      const isAccountAction = resource === null && ACCOUNT_ACTIONS.has(action);
      return {
        ...row,
        actorRole: row.actorRole ?? user?.roleCode ?? null,
        action: row.action ?? action,
        resourceType: row.resourceType ?? resource?.type ?? null,
        resourceId: row.resourceId ?? resource?.id ?? null,
        actionLabel: ACTION_LABELS[action] ?? null,
        resourceLabel: resource
          ? RESOURCE_LABELS[resource.type]
          : isAccountAction
            ? 'Tài khoản'
            : null,
        targetName: isAccountAction
          ? (user?.fullName ?? null)
          : (nameOf(resource) ?? extractNameFromBody(row.requestBody)),
        contextLabel: context ? RESOURCE_LABELS[context.type] : null,
        contextName: nameOf(context),
      };
    });
  }

  async recordUserChange(
    manager: EntityManager,
    input: UserAuditInput,
  ): Promise<void> {
    const eventRepository = manager.getRepository(AuditEvent);
    const event = await eventRepository.save(
      eventRepository.create({
        occurredAt: new Date(),
        actorUserId: input.actorId,
        aggregateType: 'User',
        aggregateId: input.targetId,
        eventType: input.eventType,
        actorRole: input.actorRole,
        targetLabel: input.targetLabel,
        reason: input.reason,
      }),
    );

    if (input.changes.length === 0) return;
    const changeRepository = manager.getRepository(AuditEventChange);
    await changeRepository.save(
      input.changes.map((change) =>
        changeRepository.create({
          auditEventId: event.id,
          fieldName: change.fieldName,
          oldValue: change.oldValue as string,
          newValue: change.newValue as string,
        }),
      ),
    );
  }

  /**
   * Generic per-record changelog, used by any module's create/update/delete
   * flow. Skips writing entirely for a no-op update (empty diff) so unrelated
   * saves (e.g. re-submitting a bulk grid with nothing actually changed)
   * don't spam the timeline.
   */
  async recordEntityChange(
    manager: EntityManager,
    input: EntityAuditInput,
  ): Promise<void> {
    // Chỉ bỏ qua khi UPDATED thực sự rỗng (save lại mà không đổi gì). Các
    // eventType khác (CREATED, DELETED, STATUS_CHANGED, ...) vẫn có ý nghĩa
    // dù không có field-diff — ví dụ DELETED không cần diff, bản thân sự
    // kiện "đã xoá" đã là thông tin cần ghi.
    if (
      input.changes.length === 0 &&
      input.eventType === AuditEventType.UPDATED
    ) {
      return;
    }

    const reason: string | undefined = REASON_REQUIRED_EVENT_TYPES.has(
      input.eventType,
    )
      ? (input.reason ??
        this.buildDefaultReason(
          input.aggregateType,
          input.eventType,
          input.changes,
        ))
      : input.reason;

    const eventRepository = manager.getRepository(AuditEvent);
    const event = await eventRepository.save(
      eventRepository.create({
        occurredAt: new Date(),
        actorUserId: input.actorId,
        aggregateType: input.aggregateType,
        aggregateId: input.aggregateId,
        parentId: input.parentId,
        eventType: input.eventType,
        actorRole: input.actorRole,
        targetLabel: input.targetLabel,
        reason,
      }),
    );

    if (input.changes.length === 0) return;
    const changeRepository = manager.getRepository(AuditEventChange);
    await changeRepository.save(
      input.changes.map((change) =>
        changeRepository.create({
          auditEventId: event.id,
          fieldName: change.fieldName,
          oldValue: change.oldValue as string,
          newValue: change.newValue as string,
        }),
      ),
    );
  }

  async findEntityHistory(
    query: QueryEntityHistoryDto,
    requesterPermissions: string[],
    requesterUserId: string,
    requesterRole?: string | null,
  ): Promise<PaginatedEntityHistory> {
    const isBomTimeline = query.aggregateType === 'BomTimeline';
    if (isBomTimeline && (!query.parentId || query.aggregateId)) {
      throw new BadRequestException('Lịch sử NPL cần parentId là ID của NPL.');
    }
    if (!query.aggregateId && !query.parentId) {
      throw new BadRequestException(
        'Cần truyền aggregateId (1 bản ghi) hoặc parentId (mọi bản ghi con của 1 cha).',
      );
    }
    if (!isHistoryViewSupported(query.aggregateType)) {
      throw new BadRequestException('Loại dữ liệu không hỗ trợ xem lịch sử.');
    }
    const requiredPermission = getHistoryViewPermission(query.aggregateType);
    const isOwnUserHistory =
      query.aggregateType === 'User' &&
      Boolean(query.aggregateId) &&
      !query.parentId &&
      query.aggregateId?.toLowerCase() === requesterUserId.toLowerCase();
    if (
      requiredPermission &&
      !requesterPermissions.includes(requiredPermission) &&
      !isOwnUserHistory
    ) {
      throw new ForbiddenException(
        'Bạn không có quyền xem lịch sử dữ liệu này.',
      );
    }

    // Workshop scoping cho NVKH khi xem lịch sử ProductionPlan (tránh lộ xưởng ngoài phạm vi)
    if (
      query.aggregateType === 'ProductionPlan' &&
      requesterRole?.trim().toUpperCase() === 'NVKH'
    ) {
      if (!query.aggregateId) {
        throw new ForbiddenException(
          'Nhân viên Kế hoạch chỉ được xem lịch sử theo từng kế hoạch thuộc xưởng phụ trách.',
        );
      }
      const allowedRows: Array<{ id: string }> =
        await this.auditEvents.manager.query(
          `SELECT p.id
           FROM production_plans p
           INNER JOIN user_workshops uw ON uw.workshop_id = p.workshop_id
           WHERE p.id = $1 AND uw.user_id = $2
           LIMIT 1`,
          [query.aggregateId, requesterUserId],
        );
      if (allowedRows.length === 0) {
        throw new ForbiddenException(
          'Bạn không được phân công phụ trách xưởng của kế hoạch này.',
        );
      }
    }

    const page = Math.max(1, query.page ?? 1);
    const limit = Math.max(1, Math.min(100, query.limit ?? 20));
    const skip = (page - 1) * limit;

    const qb = this.auditEvents.createQueryBuilder('event');
    if (isBomTimeline) {
      qb.where(
        `((event.aggregateType = :bomType AND event.aggregateId = :bomId)
          OR (event.aggregateType = :revisionType AND event.aggregateId IN
            (SELECT revision.id FROM bom_revisions revision WHERE revision.bom_id = :bomId)))`,
        { bomType: 'Bom', revisionType: 'BomRevision', bomId: query.parentId },
      );
    } else {
      qb.where('event.aggregateType = :aggregateType', {
        aggregateType: query.aggregateType,
      });
      if (query.aggregateId) {
        qb.andWhere('event.aggregateId = :aggregateId', {
          aggregateId: query.aggregateId,
        });
      }
      if (query.parentId) {
        qb.andWhere('event.parentId = :parentId', { parentId: query.parentId });
      }
    }
    if (query.search) {
      qb.andWhere('event.targetLabel ILIKE :search', {
        search: `%${query.search}%`,
      });
    }
    if (query.from) {
      qb.andWhere('event.occurredAt >= :from', { from: new Date(query.from) });
    }
    if (query.to) {
      qb.andWhere('event.occurredAt <= :to', { to: new Date(query.to) });
    }
    qb.orderBy('event.occurredAt', 'DESC').addOrderBy('event.id', 'DESC');
    qb.skip(skip).take(limit);

    const [events, total] = await qb.getManyAndCount();
    if (events.length === 0) {
      return {
        items: [],
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 0,
      };
    }

    // Không có ORDER BY thì Postgres trả thứ tự tuỳ ý (dòng vừa bị UPDATE bị
    // dồn xuống cuối) — các field của cùng 1 công đoạn bị tách rời nhau.
    const changes = await this.auditEventChanges.find({
      where: { auditEventId: In(events.map((event) => event.id)) },
      order: { id: 'ASC' },
    });
    const changesByEvent = new Map<string, AuditEventChange[]>();
    for (const change of changes) {
      const list = changesByEvent.get(change.auditEventId) ?? [];
      list.push(change);
      changesByEvent.set(change.auditEventId, list);
    }

    const revisionIds = isBomTimeline
      ? [
          ...new Set(
            events
              .filter((event) => event.aggregateType === 'BomRevision')
              .map((event) => event.aggregateId),
          ),
        ]
      : [];
    const revisionRows: { id: string; revision_no: number }[] =
      revisionIds.length
        ? await this.auditEvents.manager.query(
            'SELECT id, revision_no FROM bom_revisions WHERE id = ANY($1::uuid[])',
            [revisionIds],
          )
        : [];
    const revisionNoById = new Map(
      revisionRows.map((row) => [row.id, row.revision_no]),
    );

    const actorIds = [
      ...new Set(
        events
          .map((event) => event.actorUserId)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const actors =
      actorIds.length === 0
        ? []
        : await this.users.find({
            where: { id: In(actorIds) },
            select: ['id', 'fullName', 'email'],
          });
    const actorNameById = new Map(
      actors.map((actor) => [actor.id, actor.fullName || actor.email]),
    );

    const items = events.map((event) => {
      const entryAggregateType = event.aggregateType || query.aggregateType;
      const versionLabel = `Phiên bản ${revisionNoById.get(event.aggregateId) ?? '?'}`;
      return {
        id: event.id,
        occurredAt: event.occurredAt,
        eventType: event.eventType,
        actorUserId: event.actorUserId,
        actorName: event.actorUserId
          ? (actorNameById.get(event.actorUserId) ?? null)
          : null,
        actorRole: event.actorRole,
        targetLabel:
          isBomTimeline && event.aggregateType === 'BomRevision'
            ? event.targetLabel === versionLabel
              ? versionLabel
              : `${versionLabel} · ${event.targetLabel ?? 'Thay đổi định mức'}`
            : event.targetLabel,
        reason: event.reason,
        changes: (changesByEvent.get(event.id) ?? [])
          .filter((change) => {
            const bulk = splitBulkFieldName(change.fieldName);
            const realFieldName = bulk ? bulk.realFieldName : change.fieldName;
            return !isHiddenField(entryAggregateType, realFieldName);
          })
          .map((change) => {
            const bulk = splitBulkFieldName(change.fieldName);
            const realFieldName = bulk ? bulk.realFieldName : change.fieldName;
            const sensitive = isSensitiveField(
              entryAggregateType,
              realFieldName,
            );
            const masked =
              sensitive &&
              !canViewSensitiveFields(
                entryAggregateType,
                requesterPermissions,
                requesterRole,
              );
            return {
              fieldName: change.fieldName,
              fieldLabel: getFieldLabel(entryAggregateType, realFieldName),
              groupLabel: bulk?.rowLabel,
              oldValue: masked
                ? SENSITIVE_MASK
                : translateFieldValue(
                    entryAggregateType,
                    realFieldName,
                    change.oldValue,
                  ),
              newValue: masked
                ? SENSITIVE_MASK
                : translateFieldValue(
                    entryAggregateType,
                    realFieldName,
                    change.newValue,
                  ),
            };
          }),
      };
    });

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 0,
    };
  }

  private buildDefaultReason(
    aggregateType: string,
    eventType: AuditEventType,
    changes: EntityFieldChange[],
  ): string {
    const labels = [
      ...new Set(
        changes.map((change) =>
          getFieldLabel(
            aggregateType,
            splitBulkFieldName(change.fieldName)?.realFieldName ??
              change.fieldName,
          ),
        ),
      ),
    ];
    if (eventType === AuditEventType.DELETED) return 'Đã xoá bản ghi';
    if (eventType === AuditEventType.STATUS_CHANGED) {
      return labels.length
        ? `Đổi trạng thái: ${labels.join(', ')}`
        : 'Đổi trạng thái';
    }
    return labels.length
      ? `Cập nhật: ${labels.join(', ')}`
      : 'Cập nhật bản ghi';
  }
}
