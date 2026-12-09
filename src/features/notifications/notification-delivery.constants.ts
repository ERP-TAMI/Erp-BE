export const MAX_EMAIL_DELIVERY_ATTEMPTS = 5;
export const EMAIL_RETRY_BACKOFF_MINUTES = [1, 5, 15, 60] as const;
// A pending row younger than this is still owned by its original in-process send.
export const EMAIL_PENDING_GRACE_MINUTES = 2;
// A claimed row is re-claimable after this lease, so a crash mid-send self-heals.
export const EMAIL_CLAIM_LEASE_MINUTES = 5;
// Serial sends at up to ~30s each (SMTP timeouts) must finish inside the lease.
export const EMAIL_RETRY_BATCH_SIZE = 5;
// Rows older than this are never retried (stops a first deploy replaying old backlog).
export const EMAIL_RETRY_MAX_AGE_HOURS = 24;

// "attempt_count" on the right of an UPDATE is the pre-update value. The
// original in-process send has not counted its attempt yet (+1); a worker send
// was already counted when the row was claimed.
export function buildNextAttemptSql(attemptCounted = false): string {
  const attempt = attemptCounted ? '"attempt_count"' : '"attempt_count" + 1';
  const branches = EMAIL_RETRY_BACKOFF_MINUTES.map(
    (minutes, index) => `WHEN ${index + 1} THEN interval '${minutes} minutes'`,
  ).join(' ');
  const last =
    EMAIL_RETRY_BACKOFF_MINUTES[EMAIL_RETRY_BACKOFF_MINUTES.length - 1];
  return (
    `CASE WHEN ${attempt} >= ${MAX_EMAIL_DELIVERY_ATTEMPTS} THEN NULL ` +
    `ELSE now() + CASE ${attempt} ${branches} ELSE interval '${last} minutes' END END`
  );
}
