import {
  EmailDeliveryContext,
  NotificationsService,
} from '../notifications/notifications.service';
import { MailDeliveryWorker } from './mail-delivery.worker';
import { SmtpMailService } from './smtp-mail.service';

const COUNTED = { attemptCounted: true };
const future = () => new Date(Date.now() + 10 * 60 * 1000);

function context(
  overrides: Partial<EmailDeliveryContext> = {},
): EmailDeliveryContext {
  const lockedAt = new Date('2026-01-01T00:00:00Z');
  const lockoutUntil = overrides.lockoutUntil ?? future();
  return {
    deliveryId: 'delivery-1',
    eventCode: NotificationsService.ACCOUNT_TEMPORARILY_LOCKED_EVENT_CODE,
    body: `Khóa từ ${lockedAt.toISOString()} đến ${lockoutUntil.toISOString()}`,
    notificationCreatedAt: lockedAt,
    email: 'user@example.com',
    fullName: 'User',
    lockoutUntil,
    manuallyLockedAt: null,
    ...overrides,
  };
}

function adminLock(
  overrides: Partial<EmailDeliveryContext> = {},
): EmailDeliveryContext {
  const createdAt = new Date('2026-01-01T00:00:00Z');
  return context({
    eventCode: NotificationsService.ACCOUNT_LOCKED_EVENT_CODE,
    body: 'Lý do: Vi phạm chính sách',
    notificationCreatedAt: createdAt,
    manuallyLockedAt: createdAt,
    lockoutUntil: null,
    ...overrides,
  });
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

  it('resends a stuck temporary-lock mail with the lock event times', async () => {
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
      COUNTED,
    );
  });

  it('strips the reason prefix when resending an admin lock mail', async () => {
    notifications.claimDueEmailDeliveries.mockResolvedValue(['delivery-1']);
    notifications.getEmailDeliveryContexts.mockResolvedValue([adminLock()]);

    await worker.runOnce();

    expect(mail.sendAccountLockedEmail).toHaveBeenCalledWith({
      email: 'user@example.com',
      fullName: 'User',
      reason: 'Vi phạm chính sách',
    });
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
      COUNTED,
    );
    expect(notifications.recordEmailDeliverySent).toHaveBeenCalledWith(
      'b',
      COUNTED,
    );
  });

  it.each([
    [
      'an expired temporary lock',
      context({ lockoutUntil: new Date(Date.now() - 1000) }),
    ],
    [
      'a temporary lock lifted by an admin',
      context({ lockoutUntil: null, body: context().body }),
    ],
    [
      'a temporary lock superseded by a newer lock',
      context({
        body: context().body,
        lockoutUntil: new Date(Date.now() + 20 * 60 * 1000),
      }),
    ],
    ['a temporary lock with an unreadable body', context({ body: 'garbage' })],
    ['an admin lock that was lifted', adminLock({ manuallyLockedAt: null })],
    [
      'an admin lock superseded by a later lock',
      adminLock({
        manuallyLockedAt: new Date('2026-01-01T01:00:00Z'),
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
