import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import {
  NotificationChannel,
  NotificationDeliveryStatus,
} from '../../common/enums/database.enums';
import {
  Notification,
  NotificationCatalog,
  NotificationDeliverie,
} from './entities';
import {
  EMAIL_CLAIM_LEASE_MINUTES,
  EMAIL_PENDING_GRACE_MINUTES,
  EMAIL_RETRY_BATCH_SIZE,
  EMAIL_RETRY_MAX_AGE_HOURS,
  MAX_EMAIL_DELIVERY_ATTEMPTS,
  buildNextAttemptSql,
} from './notification-delivery.constants';

export interface EmailDeliveryContext {
  deliveryId: string;
  eventCode: string;
  body: string;
  notificationCreatedAt: Date;
  email: string;
  fullName: string;
  lockoutUntil: Date | null;
  manuallyLockedAt: Date | null;
}

@Injectable()
export class NotificationsService {
  static readonly ACCOUNT_LOCKED_EVENT_CODE = 'user.account_locked';
  static readonly ACCOUNT_TEMPORARILY_LOCKED_EVENT_CODE =
    'user.account_temporarily_locked';
  static readonly ACCOUNT_LOCKED_BODY_PREFIX = 'Lý do: ';

  constructor(
    @InjectRepository(NotificationDeliverie)
    private readonly deliveries: Repository<NotificationDeliverie>,
  ) {}

  async createAccountLockedEmailDelivery(
    manager: EntityManager,
    input: { userId: string; reason: string },
  ): Promise<{ deliveryId: string }> {
    const catalogRepository = manager.getRepository(NotificationCatalog);
    await catalogRepository.upsert(
      {
        eventCode: NotificationsService.ACCOUNT_LOCKED_EVENT_CODE,
        eventGroup: 'security',
        displayName: 'Tài khoản bị khóa',
        defaultInApp: false,
        defaultEmail: true,
        isActive: true,
      },
      ['eventCode'],
    );
    const catalog = await catalogRepository.findOneByOrFail({
      eventCode: NotificationsService.ACCOUNT_LOCKED_EVENT_CODE,
    });
    const notificationRepository = manager.getRepository(Notification);
    const notification = await notificationRepository.save(
      notificationRepository.create({
        recipientUserId: input.userId,
        notificationCatalogId: catalog.id,
        title: 'Tài khoản TAMI ERP đã bị khóa',
        body: `${NotificationsService.ACCOUNT_LOCKED_BODY_PREFIX}${input.reason}`,
        entityType: 'user',
        entityId: input.userId,
      }),
    );
    const deliveryRepository = manager.getRepository(NotificationDeliverie);
    const delivery = await deliveryRepository.save(
      deliveryRepository.create({
        notificationId: notification.id,
        channel: NotificationChannel.EMAIL,
        status: NotificationDeliveryStatus.PENDING,
        attemptCount: 0,
        lastError: null,
        nextAttemptAt: null,
        sentAt: null,
      }),
    );
    return { deliveryId: delivery.id };
  }

  async createTemporaryAccountLockEmailDelivery(
    manager: EntityManager,
    input: { userId: string; lockedAt: Date; lockoutUntil: Date },
  ): Promise<{ deliveryId: string }> {
    const catalogRepository = manager.getRepository(NotificationCatalog);
    await catalogRepository.upsert(
      {
        eventCode: NotificationsService.ACCOUNT_TEMPORARILY_LOCKED_EVENT_CODE,
        eventGroup: 'security',
        displayName: 'Tài khoản bị khóa tạm thời',
        defaultInApp: false,
        defaultEmail: true,
        isActive: true,
      },
      ['eventCode'],
    );
    const catalog = await catalogRepository.findOneByOrFail({
      eventCode: NotificationsService.ACCOUNT_TEMPORARILY_LOCKED_EVENT_CODE,
    });
    const notificationRepository = manager.getRepository(Notification);
    const notification = await notificationRepository.save(
      notificationRepository.create({
        recipientUserId: input.userId,
        notificationCatalogId: catalog.id,
        title: 'Tài khoản TAMI ERP bị khóa tạm thời',
        body: `Khóa từ ${input.lockedAt.toISOString()} đến ${input.lockoutUntil.toISOString()}`,
        entityType: 'user',
        entityId: input.userId,
      }),
    );
    const deliveryRepository = manager.getRepository(NotificationDeliverie);
    const delivery = await deliveryRepository.save(
      deliveryRepository.create({
        notificationId: notification.id,
        channel: NotificationChannel.EMAIL,
        status: NotificationDeliveryStatus.PENDING,
        attemptCount: 0,
        lastError: null,
        nextAttemptAt: null,
        sentAt: null,
      }),
    );
    return { deliveryId: delivery.id };
  }

  // attemptCounted: the worker already counted this attempt when it claimed the row.
  async recordEmailDeliverySent(
    deliveryId: string,
    options: { attemptCounted?: boolean } = {},
  ): Promise<void> {
    await this.deliveries.update(
      { id: deliveryId },
      {
        status: NotificationDeliveryStatus.SENT,
        ...(!options.attemptCounted && {
          attemptCount: () => '"attempt_count" + 1',
        }),
        lastError: null,
        nextAttemptAt: null,
        sentAt: new Date(),
      },
    );
  }

  async recordEmailDeliveryFailed(
    deliveryId: string,
    error: unknown,
    options: { attemptCounted?: boolean } = {},
  ): Promise<void> {
    await this.deliveries.update(
      { id: deliveryId },
      {
        status: NotificationDeliveryStatus.FAILED,
        ...(!options.attemptCounted && {
          attemptCount: () => '"attempt_count" + 1',
        }),
        lastError: this.sanitizeDeliveryError(error),
        nextAttemptAt: () => buildNextAttemptSql(options.attemptCounted),
        sentAt: null,
      },
    );
  }

  async recordEmailDeliverySkipped(
    deliveryId: string,
    reason: string,
  ): Promise<void> {
    await this.deliveries.update(
      { id: deliveryId },
      {
        status: NotificationDeliveryStatus.SKIPPED,
        lastError: reason,
        nextAttemptAt: null,
      },
    );
  }

  // Claims due rows with a lease (next_attempt_at) so concurrent workers or a
  // crashed worker never double-send or strand a row.
  async claimDueEmailDeliveries(
    limit = EMAIL_RETRY_BATCH_SIZE,
  ): Promise<string[]> {
    return this.deliveries.manager.transaction(async (manager) => {
      const repository = manager.getRepository(NotificationDeliverie);
      const rows = await repository
        .createQueryBuilder('d')
        .select('d.id', 'id')
        .where('d.channel = :channel', { channel: NotificationChannel.EMAIL })
        .andWhere('d.status IN (:...statuses)', {
          statuses: [
            NotificationDeliveryStatus.PENDING,
            NotificationDeliveryStatus.FAILED,
          ],
        })
        .andWhere('d.attemptCount < :max', { max: MAX_EMAIL_DELIVERY_ATTEMPTS })
        .andWhere(
          `d.createdAt > now() - interval '${EMAIL_RETRY_MAX_AGE_HOURS} hours'`,
        )
        .andWhere(
          `COALESCE(d.nextAttemptAt, d.createdAt + interval '${EMAIL_PENDING_GRACE_MINUTES} minutes') <= now()`,
        )
        .orderBy('d.createdAt', 'ASC')
        .limit(limit)
        .setLock('pessimistic_write')
        .setOnLocked('skip_locked')
        .getRawMany<{ id: string }>();
      const ids = rows.map((row) => row.id);
      if (ids.length > 0) {
        await repository.update(
          { id: In(ids) },
          {
            // Count the attempt now so a row that crashes the process cannot loop forever.
            attemptCount: () => '"attempt_count" + 1',
            nextAttemptAt: () =>
              `now() + interval '${EMAIL_CLAIM_LEASE_MINUTES} minutes'`,
          },
        );
      }
      return ids;
    });
  }

  // Body written by createTemporaryAccountLockEmailDelivery: the event's own times.
  static parseTemporaryLockBody(
    body: string,
  ): { lockedAt: Date; lockoutUntil: Date } | null {
    const match = /^Khóa từ (\S+) đến (\S+)$/.exec(body);
    if (!match) {
      return null;
    }
    const lockedAt = new Date(match[1]);
    const lockoutUntil = new Date(match[2]);
    return Number.isNaN(lockedAt.getTime()) ||
      Number.isNaN(lockoutUntil.getTime())
      ? null
      : { lockedAt, lockoutUntil };
  }

  async getEmailDeliveryContexts(
    ids: string[],
  ): Promise<EmailDeliveryContext[]> {
    if (ids.length === 0) {
      return [];
    }
    return this.deliveries.manager.query(
      `SELECT d.id AS "deliveryId",
              c.event_code AS "eventCode",
              n.body AS "body",
              n.created_at AS "notificationCreatedAt",
              u.email AS "email",
              u.full_name AS "fullName",
              u.lockout_until AS "lockoutUntil",
              u.manually_locked_at AS "manuallyLockedAt"
         FROM notification_deliveries d
         JOIN notifications n ON n.id = d.notification_id
         JOIN notification_catalog c ON c.id = n.notification_catalog_id
         JOIN users u ON u.id = n.recipient_user_id AND u.deleted_at IS NULL
        WHERE d.id = ANY($1::uuid[])`,
      [ids],
    );
  }

  private sanitizeDeliveryError(error: unknown): string {
    const code =
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      typeof error.code === 'string' &&
      /^[A-Z0-9_-]{1,64}$/.test(error.code)
        ? error.code
        : null;
    return code ? `SMTP delivery failed (${code})` : 'SMTP delivery failed';
  }
}
