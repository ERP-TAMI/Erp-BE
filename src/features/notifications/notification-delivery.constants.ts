export const MAX_EMAIL_DELIVERY_ATTEMPTS = 5;
export const EMAIL_RETRY_BACKOFF_MINUTES = [1, 5, 15, 60] as const;
// A pending row younger than this is still owned by its original in-process send.
export const EMAIL_PENDING_GRACE_MINUTES = 2;
// A claimed row is re-claimable after this lease, so a crash mid-send self-heals.
export const EMAIL_CLAIM_LEASE_MINUTES = 5;
export const EMAIL_RETRY_BATCH_SIZE = 20;

// "attempt_count" in an UPDATE refers to the pre-increment value.
export function buildNextAttemptSql(): string {
  const branches = EMAIL_RETRY_BACKOFF_MINUTES.map(
    (minutes, index) => `WHEN ${index + 1} THEN interval '${minutes} minutes'`,
  ).join(' ');
  const last =
    EMAIL_RETRY_BACKOFF_MINUTES[EMAIL_RETRY_BACKOFF_MINUTES.length - 1];
  return (
    `CASE WHEN "attempt_count" + 1 >= ${MAX_EMAIL_DELIVERY_ATTEMPTS} THEN NULL ` +
    `ELSE now() + CASE "attempt_count" + 1 ${branches} ELSE interval '${last} minutes' END END`
  );
}
