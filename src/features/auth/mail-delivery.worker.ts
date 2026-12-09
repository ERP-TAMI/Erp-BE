import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  EmailDeliveryContext,
  NotificationsService,
} from '../notifications/notifications.service';
import { SmtpMailService } from './smtp-mail.service';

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
      const skipReason = this.skipReason(context);
      if (skipReason) {
        await this.notifications.recordEmailDeliverySkipped(
          context.deliveryId,
          skipReason,
        );
        return;
      }
      await this.send(context);
    } catch (error) {
      try {
        await this.notifications.recordEmailDeliveryFailed(
          context.deliveryId,
          error,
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
        await this.notifications.recordEmailDeliverySent(deliveryId);
        return;
      } catch {
        // retry once, then give up below
      }
    }
    this.logger.error(`Delivery ${deliveryId} sent status could not be saved`);
  }

  // A lock mail is meaningless once the lock no longer applies.
  private skipReason(context: EmailDeliveryContext): string | null {
    switch (context.eventCode) {
      case NotificationsService.ACCOUNT_TEMPORARILY_LOCKED_EVENT_CODE:
        return !context.lockoutUntil ||
          context.lockoutUntil.getTime() <= Date.now()
          ? 'Temporary lock already expired'
          : null;
      case NotificationsService.ACCOUNT_LOCKED_EVENT_CODE:
        return context.manuallyLockedAt ? null : 'Account no longer locked';
      default:
        return `Unsupported event ${context.eventCode}`;
    }
  }

  private async send(context: EmailDeliveryContext): Promise<void> {
    if (
      context.eventCode ===
      NotificationsService.ACCOUNT_TEMPORARILY_LOCKED_EVENT_CODE
    ) {
      await this.mail.sendTemporaryAccountLockEmail({
        email: context.email,
        fullName: context.fullName,
        lockedAt: context.notificationCreatedAt,
        lockoutUntil: context.lockoutUntil!,
      });
      return;
    }
    await this.mail.sendAccountLockedEmail({
      email: context.email,
      fullName: context.fullName,
      reason: context.body.startsWith(
        NotificationsService.ACCOUNT_LOCKED_BODY_PREFIX,
      )
        ? context.body.slice(
            NotificationsService.ACCOUNT_LOCKED_BODY_PREFIX.length,
          )
        : context.body,
    });
  }
}
