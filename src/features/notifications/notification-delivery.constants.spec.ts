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

  it('does not add one more attempt when the claim already counted it', () => {
    const counted = buildNextAttemptSql(true);

    expect(counted).toContain(
      `WHEN "attempt_count" >= ${MAX_EMAIL_DELIVERY_ATTEMPTS} THEN NULL`,
    );
    expect(counted).toContain('CASE "attempt_count" WHEN 1');
    expect(counted).not.toContain('"attempt_count" + 1');
  });

  it('only contains numeric constants, no interpolated input', () => {
    expect(sql).not.toMatch(/\$\{|undefined|NaN/);
  });
});
