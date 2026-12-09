import {
  EMAIL_RETRY_BACKOFF_MINUTES,
  MAX_EMAIL_DELIVERY_ATTEMPTS,
  buildNextAttemptSql,
} from './notification-delivery.constants';

describe('buildNextAttemptSql', () => {
  const sql = buildNextAttemptSql();

  it('stops scheduling once the attempt limit is reached', () => {
    expect(sql).toContain(
      `WHEN "attempt_count" + 1 >= ${MAX_EMAIL_DELIVERY_ATTEMPTS} THEN NULL`,
    );
  });

  it('maps each attempt to its backoff interval', () => {
    EMAIL_RETRY_BACKOFF_MINUTES.forEach((minutes, index) => {
      expect(sql).toContain(
        `WHEN ${index + 1} THEN interval '${minutes} minutes'`,
      );
    });
  });

  it('only contains numeric constants, no interpolated input', () => {
    expect(sql).not.toMatch(/\$\{|undefined|NaN/);
  });
});
