import {
  EmailDeliveryContext,
  NotificationsService,
} from '../notifications/notifications.service';
import { MailDeliveryWorker } from './mail-delivery.worker';
import { SmtpMailService } from './smtp-mail.service';

const future = () => new Date(Date.now() + 10 * 60 * 1000);

function context(
  overrides: Partial<EmailDeliveryContext> = {},
): EmailDeliveryContext {
  return {
    deliveryId: 'delivery-1',
    eventCode: NotificationsService.ACCOUNT_TEMPORARILY_LOCKED_EVENT_CODE,
    body: 'x',
    notificationCreatedAt: new Date('2026-01-01T00:00:00Z'),
    email: 'user@example.com',
    fullName: 'User',
    lockoutUntil: future(),
    manuallyLockedAt: null,
    ...overrides,
  };
}

describe('MailDeliveryWorker', () => {
  let notifications: jest.Mocked<
    Pick<
      NotificationsService,
      | 'claimDueEmailDeliveries'
      | 'getEmailDeliveryContexts'
      | 'recordEmailDeliverySent'
      | 'recordEmailDeliveryFailed'
      | 'recordEmailDeliverySkipped'
    >
  >;
  let mail: jest.Mocked<
    Pick<
      SmtpMailService,
      'sendTemporaryAccountLockEmail' | 'sendAccountLockedEmail'
    >
  >;
  let worker: MailDeliveryWorker;

  beforeEach(() => {
    notifications = {
      claimDueEmailDeliveries: jest.fn(),
      getEmailDeliveryContexts: jest.fn(),
      recordEmailDeliverySent: jest.fn().mockResolvedValue(undefined),
      recordEmailDeliveryFailed: jest.fn().mockResolvedValue(undefined),
      recordEmailDeliverySkipped: jest.fn().mockResolvedValue(undefined),
    };
    mail = {
      sendTemporaryAccountLockEmail: jest.fn().mockResolvedValue(undefined),
      sendAccountLockedEmail: jest.fn().mockResolvedValue(undefined),
    };
    worker = new MailDeliveryWorker(
      notifications as unknown as NotificationsService,
      mail as unknown as SmtpMailService,
    );
  });

  it('does nothing when no delivery is due', async () => {
    notifications.claimDueEmailDeliveries.mockResolvedValue([]);

    await expect(worker.runOnce()).resolves.toBe(0);

    expect(notifications.getEmailDeliveryContexts).not.toHaveBeenCalled();
  });

  it('resends a stuck temporary-lock mail and records it as sent', async () => {
    const ctx = context();
    notifications.claimDueEmailDeliveries.mockResolvedValue(['delivery-1']);
    notifications.getEmailDeliveryContexts.mockResolvedValue([ctx]);

    await worker.runOnce();

    expect(mail.sendTemporaryAccountLockEmail).toHaveBeenCalledWith({
      email: 'user@example.com',
      fullName: 'User',
      lockedAt: ctx.notificationCreatedAt,
      lockoutUntil: ctx.lockoutUntil,
    });
    expect(notifications.recordEmailDeliverySent).toHaveBeenCalledWith(
      'delivery-1',
    );
  });

  it('does not mark a delivered mail failed when saving "sent" fails', async () => {
    notifications.claimDueEmailDeliveries.mockResolvedValue(['delivery-1']);
    notifications.getEmailDeliveryContexts.mockResolvedValue([context()]);
    notifications.recordEmailDeliverySent.mockRejectedValue(new Error('db'));

    await worker.runOnce();

    expect(mail.sendTemporaryAccountLockEmail).toHaveBeenCalledTimes(1);
    expect(notifications.recordEmailDeliverySent).toHaveBeenCalledTimes(2);
    expect(notifications.recordEmailDeliveryFailed).not.toHaveBeenCalled();
  });

  it('strips the reason prefix when resending an admin lock mail', async () => {
    notifications.claimDueEmailDeliveries.mockResolvedValue(['delivery-1']);
    notifications.getEmailDeliveryContexts.mockResolvedValue([
      context({
        eventCode: NotificationsService.ACCOUNT_LOCKED_EVENT_CODE,
        body: 'Lý do: Vi phạm chính sách',
        manuallyLockedAt: new Date(),
        lockoutUntil: null,
      }),
    ]);

    await worker.runOnce();

    expect(mail.sendAccountLockedEmail).toHaveBeenCalledWith({
      email: 'user@example.com',
      fullName: 'User',
      reason: 'Vi phạm chính sách',
    });
  });

  it('records a failure and keeps going when one send throws', async () => {
    const error = Object.assign(new Error('boom'), { code: 'ETIMEDOUT' });
    mail.sendTemporaryAccountLockEmail
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(undefined);
    notifications.claimDueEmailDeliveries.mockResolvedValue(['a', 'b']);
    notifications.getEmailDeliveryContexts.mockResolvedValue([
      context({ deliveryId: 'a' }),
      context({ deliveryId: 'b' }),
    ]);

    await worker.runOnce();

    expect(notifications.recordEmailDeliveryFailed).toHaveBeenCalledWith(
      'a',
      error,
    );
    expect(notifications.recordEmailDeliverySent).toHaveBeenCalledWith('b');
  });

  it.each([
    [
      'an expired temporary lock',
      context({ lockoutUntil: new Date(Date.now() - 1000) }),
    ],
    [
      'an admin lock that was lifted',
      context({
        eventCode: NotificationsService.ACCOUNT_LOCKED_EVENT_CODE,
        manuallyLockedAt: null,
      }),
    ],
    ['an unknown event', context({ eventCode: 'user.unknown' })],
  ])('skips %s without sending', async (_name, ctx) => {
    notifications.claimDueEmailDeliveries.mockResolvedValue(['delivery-1']);
    notifications.getEmailDeliveryContexts.mockResolvedValue([ctx]);

    await worker.runOnce();

    expect(mail.sendTemporaryAccountLockEmail).not.toHaveBeenCalled();
    expect(mail.sendAccountLockedEmail).not.toHaveBeenCalled();
    expect(notifications.recordEmailDeliverySkipped).toHaveBeenCalledWith(
      'delivery-1',
      expect.any(String),
    );
  });

  it('skips claimed rows whose recipient no longer exists', async () => {
    notifications.claimDueEmailDeliveries.mockResolvedValue(['gone']);
    notifications.getEmailDeliveryContexts.mockResolvedValue([]);

    await worker.runOnce();

    expect(notifications.recordEmailDeliverySkipped).toHaveBeenCalledWith(
      'gone',
      expect.any(String),
    );
  });

  it('never throws out of the cron callback and releases the run guard', async () => {
    notifications.claimDueEmailDeliveries.mockRejectedValueOnce(
      new Error('db down'),
    );
    await expect(worker.handleCron()).resolves.toBeUndefined();

    notifications.claimDueEmailDeliveries.mockResolvedValueOnce([]);
    await expect(worker.runOnce()).resolves.toBe(0);
    expect(notifications.claimDueEmailDeliveries).toHaveBeenCalledTimes(2);
  });

  it('does not overlap two runs', async () => {
    let release!: (ids: string[]) => void;
    notifications.claimDueEmailDeliveries.mockReturnValueOnce(
      new Promise<string[]>((resolve) => {
        release = resolve;
      }),
    );
    const first = worker.runOnce();

    await expect(worker.runOnce()).resolves.toBe(0);

    release([]);
    await first;
    expect(notifications.claimDueEmailDeliveries).toHaveBeenCalledTimes(1);
  });
});
