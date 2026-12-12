import { FixedWindowCap, isImportantHttpAudit } from './http-audit-importance';

describe('isImportantHttpAudit', () => {
  it.each([
    ['login', null],
    ['login_failed', null],
    ['logout', null],
    ['password_change', null],
    ['password_reset', null],
    ['send_account_email', 'users'],
    ['delete', 'styles'],
    ['discontinue', 'boms'],
    ['update', 'users'],
    ['create', 'users'],
  ] as const)('keeps %s on %s in Postgres', (action, resourceType) => {
    expect(isImportantHttpAudit({ action, resourceType })).toBe(true);
  });

  it.each([
    ['create', 'styles'],
    ['update', 'purchase-orders'],
    ['upload', 'documents'],
    ['status_change', 'boms'],
    ['reorder', 'operation-steps'],
  ] as const)('sends %s on %s to CloudWatch only', (action, resourceType) => {
    expect(isImportantHttpAudit({ action, resourceType })).toBe(false);
  });
});

describe('FixedWindowCap', () => {
  it('allows up to the cap per window and resets after it', () => {
    const cap = new FixedWindowCap(2, 1000);

    expect(cap.tryAcquire(0)).toBe(true);
    expect(cap.tryAcquire(10)).toBe(true);
    expect(cap.tryAcquire(20)).toBe(false);
    expect(cap.tryAcquire(1001)).toBe(true);
  });
});
