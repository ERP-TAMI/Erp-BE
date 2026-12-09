import {
  HTTP_AUDIT_LINE_MAX_BYTES,
  HttpAuditLineRecord,
  buildHttpAuditLine,
} from './http-audit-line.util';

function record(overrides: Partial<HttpAuditLineRecord> = {}) {
  return {
    ts: '2026-12-09T00:00:00.000Z',
    type: 'http_audit',
    method: 'POST',
    path: '/styles',
    statusCode: 201,
    durationMs: 12,
    actorUserId: 'user-1',
    actorIdentifier: 'sa@tami.test',
    actorRole: 'SA',
    ip: '1.2.3.4',
    userAgent: 'jest',
    requestId: 'req-1',
    action: 'create',
    resourceType: 'styles',
    resourceId: null,
    query: {},
    body: { name: 'a' },
    error: null,
    important: false,
    ...overrides,
  } as HttpAuditLineRecord;
}

describe('buildHttpAuditLine', () => {
  it('keeps a small record intact on a single JSON line', () => {
    const built = buildHttpAuditLine(record());

    expect(built.truncated).toBe(false);
    expect(built.line).not.toContain('\n');
    expect(JSON.parse(built.line)).toMatchObject({
      type: 'http_audit',
      requestId: 'req-1',
      body: { name: 'a' },
      truncated: false,
    });
  });

  it('truncates a huge body, flags it and stays under the cap', () => {
    const big = { lines: Array.from({ length: 3000 }, (_, i) => ({ i })) };
    const built = buildHttpAuditLine(record({ body: big }));

    expect(built.truncated).toBe(true);
    expect(Buffer.byteLength(built.line)).toBeLessThanOrEqual(
      HTTP_AUDIT_LINE_MAX_BYTES,
    );
    const parsed = JSON.parse(built.line);
    expect(parsed.truncated).toBe(true);
    expect(parsed.originalBytes).toBeGreaterThan(HTTP_AUDIT_LINE_MAX_BYTES);
    expect(parsed.body._truncated).toBe(true);
    expect(parsed.requestId).toBe('req-1');
  });

  it('still emits the event when body and query are both enormous', () => {
    const huge = 'x'.repeat(100_000);
    const built = buildHttpAuditLine(
      record({ body: { a: huge }, query: { q: huge } }),
    );

    expect(Buffer.byteLength(built.line)).toBeLessThanOrEqual(
      HTTP_AUDIT_LINE_MAX_BYTES,
    );
    expect(JSON.parse(built.line).action).toBe('create');
  });

  it('caps multibyte content by bytes, not characters', () => {
    const built = buildHttpAuditLine(record({ body: { t: 'ệ'.repeat(6000) } }));

    expect(Buffer.byteLength(built.line)).toBeLessThanOrEqual(
      HTTP_AUDIT_LINE_MAX_BYTES,
    );
  });

  it('shortens an oversized user agent and error message', () => {
    const parsed = JSON.parse(
      buildHttpAuditLine(
        record({ userAgent: 'u'.repeat(900), error: 'e'.repeat(5000) }),
      ).line,
    );

    expect(parsed.userAgent.length).toBe(300);
    expect(parsed.error.length).toBe(1000);
  });
});
