import { HttpAuditAction } from './http-audit-classifier';

/**
 * Mọi request ghi dữ liệu đều đi vào CloudWatch; chỉ những sự kiện dưới đây còn
 * được giữ trong Postgres để màn hình Nhật ký hệ thống truy vấn nhanh: bảo mật
 * tài khoản, thao tác trên người dùng, và xoá/ngừng bản ghi. Lịch sử thay đổi
 * theo từng bản ghi nghiệp vụ nằm ở audit_events, không phụ thuộc bảng này.
 */
const SECURITY_ACTIONS: ReadonlySet<HttpAuditAction> = new Set([
  'login',
  'login_failed',
  'logout',
  'password_change',
  'password_reset_request',
  'password_reset',
  'password_setup',
  'send_account_email',
]);

const DESTRUCTIVE_ACTIONS: ReadonlySet<HttpAuditAction> = new Set([
  'delete',
  'discontinue',
]);

export function isImportantHttpAudit(input: {
  action: HttpAuditAction;
  resourceType: string | null;
}): boolean {
  return (
    SECURITY_ACTIONS.has(input.action) ||
    DESTRUCTIVE_ACTIONS.has(input.action) ||
    input.resourceType === 'users'
  );
}

/** Trần số dòng ghi DB mỗi phút: chặn tấn công đăng nhập sai làm cạn pool kết nối. */
export class FixedWindowCap {
  private windowStart = 0;
  private count = 0;

  constructor(
    private readonly maxPerWindow: number,
    private readonly windowMs = 60_000,
  ) {}

  tryAcquire(now = Date.now()): boolean {
    if (now - this.windowStart >= this.windowMs) {
      this.windowStart = now;
      this.count = 0;
    }
    if (this.count >= this.maxPerWindow) return false;
    this.count += 1;
    return true;
  }
}
