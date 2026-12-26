import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Observable, Subject } from 'rxjs';
import { UserWorkshop } from '../entities/UserWorkshop.entity';
import type { ProductionPlanSsePayload } from './production-plan.types';

export type SseFrame = {
  id?: string;
  event?: string;
  data?: string;
  comment?: string;
};

type ActiveClient = {
  connectionId: string;
  userId: string;
  roleCode: string;
  subject: Subject<SseFrame>;
};

const MAX_CONNECTIONS_PER_USER = 5;

@Injectable()
export class ProductionPlansSseService implements OnModuleDestroy {
  private readonly logger = new Logger(ProductionPlansSseService.name);
  private readonly clients = new Map<string, ActiveClient>();
  private readonly nvkhScopeCache = new Map<string, Set<string>>();
  private readonly heartbeatTimer: NodeJS.Timeout;
  private eventSeq = 0;

  constructor(
    @InjectRepository(UserWorkshop)
    private readonly userWorkshops: Repository<UserWorkshop>,
  ) {
    this.heartbeatTimer = setInterval(() => {
      this.broadcastHeartbeat();
    }, 30_000);
    if (typeof this.heartbeatTimer.unref === 'function') {
      this.heartbeatTimer.unref();
    }
  }

  onModuleDestroy(): void {
    clearInterval(this.heartbeatTimer);
    for (const client of this.clients.values()) {
      client.subject.complete();
    }
    this.clients.clear();
  }

  subscribe(userId: string, roleCode: string): Observable<SseFrame> {
    // Giới hạn tối đa kết nối đồng thời mỗi user để tránh cạn tài nguyên
    const userConnections = [...this.clients.values()].filter(
      (c) => c.userId === userId,
    );
    if (userConnections.length >= MAX_CONNECTIONS_PER_USER) {
      const oldest = userConnections[0];
      oldest.subject.next({ event: 'connection:replaced', data: '{}' });
      oldest.subject.complete();
      this.clients.delete(oldest.connectionId);
    }

    const connectionId = `${userId}:${Date.now()}:${++this.eventSeq}`;
    const subject = new Subject<SseFrame>();
    const normalizedRole = roleCode.trim().toUpperCase();

    this.clients.set(connectionId, {
      connectionId,
      userId,
      roleCode: normalizedRole,
      subject,
    });

    return new Observable<SseFrame>((subscriber) => {
      const sub = subject.subscribe(subscriber);
      // Gửi khung kết nối ban đầu để xác nhận stream đã thông
      subscriber.next({
        comment: `connected ${new Date().toISOString()}`,
      });
      return () => {
        sub.unsubscribe();
        this.clients.delete(connectionId);
        // Dọn cache scope NVKH khi user không còn kết nối SSE nào
        const stillConnected = [...this.clients.values()].some(
          (c) => c.userId === userId,
        );
        if (!stillConnected) {
          this.nvkhScopeCache.delete(userId);
        }
      };
    });
  }

  invalidateUserScopeCache(userId: string): void {
    this.nvkhScopeCache.delete(userId);
  }

  async emitPlanEvent(payload: ProductionPlanSsePayload): Promise<void> {
    if (this.clients.size === 0) return;
    const frameId = `evt-${Date.now()}-${++this.eventSeq}`;
    const fullFrame: SseFrame = {
      id: frameId,
      event: payload.event,
      data: JSON.stringify(payload),
    };

    for (const client of this.clients.values()) {
      try {
        if (client.roleCode !== 'NVKH') {
          client.subject.next(fullFrame);
          continue;
        }

        const assigned = await this.getCachedNvkhWorkshops(client.userId);
        const scopedWorkshopIds = payload.workshopIds.filter((wsId) =>
          assigned.has(wsId),
        );
        if (scopedWorkshopIds.length > 0) {
          // Lọc workshopIds theo phạm vi NVKH để không lộ UUID xưởng ngoài phạm vi
          client.subject.next({
            id: frameId,
            event: payload.event,
            data: JSON.stringify({
              ...payload,
              workshopIds: scopedWorkshopIds,
            }),
          });
        }
      } catch (err) {
        this.logger.warn(
          `SSE emit failed for user ${client.userId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  emitScopeUpdated(
    targetUserId: string,
    workshopIds: string[],
    actorId: string,
  ): void {
    this.invalidateUserScopeCache(targetUserId);
    if (this.clients.size === 0) return;

    const payload: ProductionPlanSsePayload = {
      event: 'scope:updated',
      workshopIds,
      periods: [],
      planIds: [],
      actorId,
      targetUserId,
      timestamp: new Date().toISOString(),
    };

    const frame: SseFrame = {
      id: `evt-${Date.now()}-${++this.eventSeq}`,
      event: 'scope:updated',
      data: JSON.stringify(payload),
    };

    for (const client of this.clients.values()) {
      if (client.userId === targetUserId) {
        client.subject.next(frame);
      }
    }
  }

  private async getCachedNvkhWorkshops(userId: string): Promise<Set<string>> {
    const cached = this.nvkhScopeCache.get(userId);
    if (cached) return cached;
    const rows = await this.userWorkshops.find({
      where: { userId },
      select: ['workshopId'],
    });
    const set = new Set(rows.map((r) => r.workshopId));
    this.nvkhScopeCache.set(userId, set);
    return set;
  }

  private broadcastHeartbeat(): void {
    if (this.clients.size === 0) return;
    const frame: SseFrame = {
      comment: `heartbeat ${new Date().toISOString()}`,
    };
    for (const client of this.clients.values()) {
      client.subject.next(frame);
    }
  }
}
