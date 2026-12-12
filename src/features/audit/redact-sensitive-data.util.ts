// Khớp theo từ khoá nằm trong tên field (không phân biệt hoa thường) để bắt cả
// resetToken, setupToken, apiKey, clientSecret... chứ không chỉ vài tên cố định.
const SENSITIVE_KEY_RE =
  /pass(word|wd)|secret|token|authorization|cookie|api[-_]?key|signature|credential|private[-_]?key|x-origin-verify/i;
const SENSITIVE_EXACT_KEYS = new Set(['otp', 'pin', 'cvv']);

const REDACTED = '[REDACTED]';

// Link S3 đã ký (presigned) là thông tin đăng nhập tạm thời: query string chứa
// access key + chữ ký còn hiệu lực. FE đôi khi gửi lại nguyên link này trong
// body (VD section1ImageUrl), nên phải cắt bỏ query trước khi ghi nhật ký.
const PRESIGNED_URL_RE = /X-Amz-(Signature|Credential)=/i;

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{1,63}$/;

function stripPresignedQuery(value: string): string {
  if (!PRESIGNED_URL_RE.test(value)) return value;
  return value.split('?')[0];
}

export function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase();
  return SENSITIVE_EXACT_KEYS.has(lower) || SENSITIVE_KEY_RE.test(lower);
}

/**
 * Định danh người thao tác lấy từ body đăng nhập chưa xác thực. Người dùng gõ
 * nhầm mật khẩu vào ô email thì giá trị đó không được vào nhật ký: chỉ giữ lại
 * khi trông giống một địa chỉ email.
 */
export function sanitizeActorIdentifier(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  return EMAIL_RE.test(value) ? value : REDACTED;
}

export function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  // Quá sâu thì không lọc tiếp được — thay bằng placeholder thay vì trả nguyên,
  // không thì mật khẩu/link đã ký lồng sâu sẽ lọt vào nhật ký.
  if (depth > 5) return '[TRUNCATED]';

  if (typeof value === 'string') return stripPresignedQuery(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1));
  }

  if (typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      result[key] = isSensitiveKey(key)
        ? REDACTED
        : redactSensitiveData(val, depth + 1);
    }
    return result;
  }

  return value;
}
