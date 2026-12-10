import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  EmailDeliveryContext,
  NotificationsService,
} from '../notifications/notifications.service';
import { SmtpMailService } from './smtp-mail.service';

// Admin lock writes the notification and users.manually_locked_at in one transaction.
const SUPERSEDED_TOLERANCE_MS = 60_000;

type Plan =
  | { skip: string }
  | { temporaryLock: { lockedAt: Date; lockoutUntil: Date } }
  | { adminLockReason: string };

@Injectable()
export class MailDeliveryWorker {
  private readonly logger = new Logger(MailDeliveryWorker.name);
  private running = false;

  constructor(
    private readonly notifications: NotificationsService,
    private readonly mail: SmtpMailService,
  ) {}

  @Cron(CronExpression.EVERY_30_SECONDS)
  async handleCron(): Promise<void> {
    await this.runOnce();
  }

  async runOnce(): Promise<number> {
    if (this.running) {
      return 0;
    }
    this.running = true;
    try {
      const ids = await this.notifications.claimDueEmailDeliveries();
      if (ids.length === 0) {
        return 0;
      }
      const contexts = await this.notifications.getEmailDeliveryContexts(ids);
      const found = new Set(contexts.map((context) => context.deliveryId));
      for (const id of ids.filter((value) => !found.has(value))) {
        await this.notifications.recordEmailDeliverySkipped(
          id,
          'Recipient or notification no longer exists',
        );
      }
      for (const context of contexts) {
        await this.deliver(context);
      }
      return ids.length;
    } catch (error) {
      this.logger.error(
        `Mail retry run failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      return 0;
    } finally {
      this.running = false;
    }
  }

  private async deliver(context: EmailDeliveryContext): Promise<void> {
    try {
      const plan = this.plan(context);
      if ('skip' in plan) {
        await this.notifications.recordEmailDeliverySkipped(
          context.deliveryId,
          plan.skip,
        );
        return;
      }
      await this.send(context, plan);
    } catch (error) {
      try {
        await this.notifications.recordEmailDeliveryFailed(
          context.deliveryId,
          error,
          { attemptCounted: true },
        );
      } catch {
        this.logger.error(
          `Delivery ${context.deliveryId} failed status could not be saved`,
        );
      }
      return;
    }
    await this.recordSent(context.deliveryId);
  }

  // The mail is already out: a failed status write must never schedule a resend.
  private async recordSent(deliveryId: string): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        await this.notifications.recordEmailDeliverySent(deliveryId, {
          attemptCounted: true,
        });
        return;
      } catch {
        // retry once, then give up below
      }
    }
    this.logger.error(`Delivery ${deliveryId} sent status could not be saved`);
  }

  // Decide from the event's own data, not just the user's current state, so a
  // retry never sends an outdated lock or one superseded by a newer lock.
  private plan(context: EmailDeliveryContext): Plan {
    switch (context.eventCode) {
      case NotificationsService.ACCOUNT_TEMPORARILY_LOCKED_EVENT_CODE: {
        const lock = NotificationsService.parseTemporaryLockBody(context.body);
        if (!lock) {
          return { skip: 'Unreadable temporary lock notification' };
        }
        if (lock.lockoutUntil.getTime() <= Date.now()) {
          return { skip: 'Temporary lock already expired' };
        }
        if (
          !context.lockoutUntil ||
          Math.abs(
            context.lockoutUntil.getTime() - lock.lockoutUntil.getTime(),
          ) > 1000
        ) {
          return { skip: 'Temporary lock lifted or superseded' };
        }
        return { temporaryLock: lock };
      }
      case NotificationsService.ACCOUNT_LOCKED_EVENT_CODE: {
        if (!context.manuallyLockedAt) {
          return { skip: 'Account no longer locked' };
        }
        if (
          context.manuallyLockedAt.getTime() -
            context.notificationCreatedAt.getTime() >
          SUPERSEDED_TOLERANCE_MS
        ) {
          return { skip: 'Lock superseded by a newer lock' };
        }
        const prefix = NotificationsService.ACCOUNT_LOCKED_BODY_PREFIX;
        return {
          adminLockReason: context.body.startsWith(prefix)
            ? context.body.slice(prefix.length)
            : context.body,
        };
      }
      default:
        return { skip: `Unsupported event ${context.eventCode}` };
    }
  }

  private async send(
    context: EmailDeliveryContext,
    plan: Exclude<Plan, { skip: string }>,
  ): Promise<void> {
    if ('temporaryLock' in plan) {
      await this.mail.sendTemporaryAccountLockEmail({
        email: context.email,
        fullName: context.fullName,
        ...plan.temporaryLock,
      });
      return;
    }
    await this.mail.sendAccountLockedEmail({
      email: context.email,
      fullName: context.fullName,
      reason: plan.adminLockReason,
    });
  }
}
