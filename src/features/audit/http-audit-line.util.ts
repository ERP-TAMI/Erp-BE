export const HTTP_AUDIT_LINE_MAX_BYTES = 8 * 1024;
const BODY_PREVIEW_CHARS = 2000;
const QUERY_PREVIEW_CHARS = 500;
const ERROR_MAX_CHARS = 1000;
const USER_AGENT_MAX_CHARS = 300;
const PATH_MAX_CHARS = 1000;

export interface HttpAuditLineRecord {
  ts: string;
  type: 'http_audit';
  method: string;
  path: string;
  statusCode: number | null;
  durationMs: number | null;
  actorUserId: string | null;
  actorIdentifier: string | null;
  actorRole: string | null;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
  action: string | null;
  resourceType: string | null;
  resourceId: string | null;
  query: Record<string, unknown> | null;
  body: unknown;
  error: string | null;
  important: boolean;
}

export interface BuiltHttpAuditLine {
  line: string;
  truncated: boolean;
  originalBytes: number;
}

function cut(value: string | null, max: number): string | null {
  return value !== null && value.length > max ? value.slice(0, max) : value;
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

export function capJson(value: unknown, maxChars: number): unknown {
  if (value === null || value === undefined) return value;
  const text = JSON.stringify(value);
  return text.length > maxChars
    ? { _truncated: true, preview: text.slice(0, maxChars) }
    : value;
}

/**
 * Dựng một dòng JSON không vượt trần kích thước (mặc định 8 KB) để một request
 * có body lớn (lưu hàng loạt NPL, bảng công đoạn) không làm đội chi phí
 * CloudWatch. Cắt theo thứ tự: body, query, rồi cuối cùng bỏ hẳn body/query.
 */
export function buildHttpAuditLine(
  record: HttpAuditLineRecord,
  maxBytes = HTTP_AUDIT_LINE_MAX_BYTES,
): BuiltHttpAuditLine {
  const base: HttpAuditLineRecord = {
    ...record,
    path: cut(record.path, PATH_MAX_CHARS) ?? '',
    userAgent: cut(record.userAgent, USER_AGENT_MAX_CHARS),
    error: cut(record.error, ERROR_MAX_CHARS),
  };
  const full = JSON.stringify({ ...base, truncated: false });
  const originalBytes = byteLength(full);
  if (originalBytes <= maxBytes) {
    return { line: full, truncated: false, originalBytes };
  }

  const attempts: Array<Partial<HttpAuditLineRecord>> = [
    { body: capJson(base.body, BODY_PREVIEW_CHARS) },
    {
      body: capJson(base.body, BODY_PREVIEW_CHARS),
      query: capJson(base.query, QUERY_PREVIEW_CHARS) as Record<
        string,
        unknown
      > | null,
    },
    { body: { _truncated: true }, query: { _truncated: true } },
  ];
  for (const override of attempts) {
    const line = JSON.stringify({
      ...base,
      ...override,
      truncated: true,
      originalBytes,
    });
    if (byteLength(line) <= maxBytes) {
      return { line, truncated: true, originalBytes };
    }
  }
  // Phần cố định cũng quá lớn (không thể xảy ra với giới hạn cột): vẫn trả dòng
  // đã bỏ body/query thay vì làm mất sự kiện.
  return {
    line: JSON.stringify({
      ...base,
      body: { _truncated: true },
      query: { _truncated: true },
      truncated: true,
      originalBytes,
    }),
    truncated: true,
    originalBytes,
  };
}
