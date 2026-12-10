# Nhật ký request, truy vấn, xoá và sao lưu (TAMI-129)

Tài liệu thiết kế + vận hành cho log của request ghi dữ liệu. Phần hạ tầng (CloudWatch,
cảnh báo chi phí, IAM, lifecycle S3) nằm ở repo `infra`, tài liệu `docs/http-audit-logging.md` của repo đó.

## 1. Ba tầng dữ liệu

| Tầng | Chứa gì | Nơi lưu | Truy vấn | Thời hạn |
|---|---|---|---|---|
| 1. Lịch sử nghiệp vụ | Thay đổi theo từng bản ghi (Style, PO, BOM, User...) | Postgres `audit_events`, `audit_event_changes`, ghi **cùng transaction** với dữ liệu | `GET /audit/history`, drawer lịch sử | Giữ dài hạn. Kế hoạch xoá: mục 5 |
| 2. Sự kiện quan trọng | Đăng nhập/đăng nhập sai/đăng xuất, đổi/đặt lại mật khẩu, gửi mail tài khoản, mọi thao tác trên `users`, xoá/ngừng bản ghi | Postgres `http_audit_logs` | Màn hình "Nhật ký hệ thống" (`GET /audit`) | `HTTP_AUDIT_DB_RETENTION_DAYS` (mặc định 180), lưu S3 trước khi xoá |
| 3. Nhật ký kỹ thuật đầy đủ | **Mọi** request POST/PUT/PATCH/DELETE (kể cả 401/403/404, lỗi), đã redact, tối đa 8 KB/dòng | File JSONL, CloudWatch agent đẩy lên CloudWatch Logs `/<prefix>/http-audit` | CloudWatch Logs Insights | 90 ngày (Terraform) |

Tầng 2 là tập con của tầng 3: một sự kiện quan trọng được ghi **cả hai nơi**. Nếu CloudWatch hay agent lỗi,
tầng 2 và tầng 1 không bị ảnh hưởng. Màn hình "Nhật ký hệ thống" vẫn chạy như cũ, chỉ còn hiển thị các sự kiện quan trọng.

Cái gì là "quan trọng": `src/features/audit/http-audit-importance.ts`. Muốn thêm/bớt loại sự kiện thì sửa ở đó.

## 2. Luồng ghi

```
request ghi dữ liệu → HttpAuditLogMiddleware (res.on('finish'))
   ├─ luôn: redact → dựng dòng JSON ≤ 8 KB → HttpAuditSink → file → CloudWatch agent → CloudWatch Logs
   └─ nếu quan trọng và chưa vượt trần HTTP_AUDIT_DB_MAX_PER_MINUTE → AuditService.recordHttpRequest → Postgres
```

- Ghi file bất đồng bộ, không dùng connection DB, không chặn request. Mất kết nối CloudWatch không ảnh hưởng app.
- Không mở được file (thiếu thư mục/quyền): tự chuyển sang stdout (dòng vẫn vào nhóm log container), có log cảnh báo.
- Đường ghi DB giờ chỉ còn sự kiện quan trọng, có trần mỗi phút để một đợt tấn công đăng nhập sai không làm cạn pool (max 10). Sự kiện vượt trần vẫn nằm trong file/CloudWatch.
- `requestId` giờ là UUID (hoặc `X-Request-Id` hợp lệ từ proxy) và trả lại trong header `X-Request-Id`, để đối chiếu log với phản hồi. Trước đây chỉ là bộ đếm lặp lại sau mỗi lần restart.

### Redact và giới hạn
- Che mọi field có tên chứa `password`, `secret`, `token`, `authorization`, `cookie`, `apikey`, `signature`, `credential`, `privatekey`, và `otp`/`pin`/`cvv`. Cắt query của presigned URL S3. Quá 5 tầng thì `[TRUNCATED]`.
- Email đăng nhập chưa xác thực chỉ được ghi nếu trông giống email; nếu không (VD gõ nhầm mật khẩu vào ô email) ghi `[REDACTED]`.
- Dòng quá 8 KB: cắt `body` (giữ 2000 ký tự đầu, `truncated: true`, `originalBytes`), rồi `query`. Body lưu trong Postgres cắt ở 4000 ký tự.

### Định dạng một dòng
`ts, type:"http_audit", method, path, statusCode, durationMs, actorUserId, actorIdentifier, actorRole, ip, userAgent, requestId, action, resourceType, resourceId, query, body, error, important, truncated, originalBytes`

## 3. Cấu hình

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `HTTP_AUDIT_LOG_FILE` | prod: `/var/log/tami-erp/http-audit.jsonl`; còn lại `./logs/http-audit.jsonl`; `off` để tắt | Đường dẫn file JSONL |
| `HTTP_AUDIT_DB_MAX_PER_MINUTE` | 120 | Trần ghi DB mỗi phút |
| `HTTP_AUDIT_PURGE_ENABLED` | `true` ở production, `false` nơi khác | Bật job dọn |
| `HTTP_AUDIT_DB_RETENTION_DAYS` | 180 (tối thiểu 30, giá trị nhỏ hơn bị bỏ qua) | Giữ bao lâu trong Postgres |

## 4. Kế hoạch xoá `http_audit_logs` (đã cài đặt)

Job `HttpAuditRetentionService` chạy mỗi ngày lúc **03:15 giờ Việt Nam** (`@nestjs/schedule`).

1. Lấy khoá advisory của Postgres. Không lấy được (tiến trình khác đang chạy) thì bỏ qua.
2. Tìm dòng cũ nhất có `occurred_at` quá hạn, lấy theo **từng ngày UTC**, tối đa 20.000 dòng mỗi lô.
3. **Lưu**: nén gzip JSONL, đưa lên S3 `audit-archive/http_audit_logs/YYYY/MM/DD/<thời-điểm-dòng-đầu>_<id>.jsonl.gz`, kèm metadata `rowcount`, `sha256`, `minoccurredat`, `maxoccurredat`.
4. **Kiểm tra**: đọc lại kích thước object trên S3, phải bằng đúng số byte đã gửi.
5. **Chỉ khi đó mới xoá** đúng các `id` đã lưu (từng nhóm 1000). Lỗi ở bước 3 hoặc 4: dừng, không xoá gì; lần chạy sau thử lại đúng lô đó. Khoá đối tượng xác định theo dòng đầu nên ghi lại là ghi đè an toàn (bucket có versioning).
6. Mỗi lần chạy tối đa 50 lô; phần còn lại để hôm sau. Kết thúc ghi một dòng log `{"event":"http_audit_purge","parts":..,"archivedRows":..,"deletedRows":..}`.

Job không bao giờ xoá khi chưa có bản lưu. Nếu bucket/quyền S3 hỏng, bảng chỉ lớn thêm, không mất dữ liệu.
Nên đặt cảnh báo theo dòng log `Http audit purge failed` nếu muốn biết sớm.

## 5. Kế hoạch xoá `audit_events` / `audit_event_changes` (chưa cài đặt)

Đây là lịch sử nghiệp vụ nên giữ lâu hơn. Đề xuất, cần chủ sản phẩm duyệt trước khi làm:
- Giữ **24 tháng** trong Postgres, sau đó lưu S3 theo cùng cơ chế mục 4 (`audit-archive/audit_events/...`, lưu cả `audit_event_changes` theo `audit_event_id`), kiểm tra, rồi xoá. Xoá `audit_events` kéo theo các dòng con.
- Chỉ lưu và xoá cả "gói" của một aggregate đã hết hạn để không để lại lịch sử cụt.
- Làm như một task riêng, mặc định tắt (`AUDIT_EVENTS_PURGE_ENABLED=false`), chạy thử ở dev với số liệu thật trước.
- Trước đó cần đo kích thước bảng thực tế trên prod (chưa có số).

## 6. Sao lưu

Dữ liệu được bảo vệ ở nhiều lớp, không phụ thuộc lẫn nhau:
1. **Backup DB hằng đêm + WAL lên S3 backup bucket (giữ 7 ngày)** — đã có từ trước, bao gồm cả hai nhóm bảng audit.
2. **Bản lưu trước khi xoá** (mục 4): nằm ở bucket dữ liệu, có **versioning**. Terraform thêm quy tắc lifecycle chuyển sang lớp lưu trữ rẻ sau 90 ngày, hết hạn phiên bản cũ sau 30 ngày, mặc định **không** xoá object hiện tại.
3. **Chặn xoá**: role của app bị `Deny s3:DeleteObject`/`DeleteObjectVersion` trên `audit-archive/*`. Ngay cả khi app bị chiếm quyền cũng không xoá được bản lưu.
4. **CloudWatch** giữ 90 ngày (Terraform quản lý, agent không tự tạo nhóm vô hạn).
5. Mỗi quý, khi diễn tập khôi phục DB, thử luôn khôi phục một file `audit-archive` (mục 7.2).

Giới hạn cần biết: bản lưu S3 và backup DB cùng tài khoản AWS. Nếu cần chống mất cả tài khoản thì phải copy sang tài khoản khác (đã nêu trong tài liệu kiến trúc, chưa làm).

## 7. Vận hành

### 7.1 Tìm trong CloudWatch (90 ngày gần nhất)
Xem mẫu truy vấn trong `infra/docs/http-audit-logging.md` (theo người dùng, theo `requestId`, đăng nhập sai 24 giờ).

### 7.2 Khôi phục dòng đã lưu về Postgres
Đã chạy thử trên Postgres thật với dữ liệu có dấu `\`, dấu nháy kép và tiếng Việt; chạy lại nhiều lần không tạo dòng trùng.

```bash
aws s3 cp s3://<customer-bucket>/audit-archive/http_audit_logs/2026/05/23/<file>.jsonl.gz .
gunzip <file>.jsonl.gz
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
CREATE TEMP TABLE import_raw (j jsonb);
\copy import_raw FROM '<file>.jsonl' WITH (FORMAT csv, QUOTE e'\x01', DELIMITER e'\x02')
INSERT INTO http_audit_logs
  SELECT (jsonb_populate_record(NULL::http_audit_logs, j)).* FROM import_raw
  ON CONFLICT (id) DO NOTHING;
SQL
```
Lưu ý: dòng khôi phục nếu cũ hơn hạn giữ sẽ bị job dọn lại lưu và xoá vào đêm sau. Muốn xem lâu hơn thì tạm tăng `HTTP_AUDIT_DB_RETENTION_DAYS` hoặc đọc thẳng file.

### 7.3 Đổi thời hạn
- Postgres: đặt `HTTP_AUDIT_DB_RETENTION_DAYS`, khởi động lại app. Giảm hạn sẽ làm job lưu + xoá dần phần dôi ra (tối đa 50 lô mỗi đêm).
- CloudWatch: biến Terraform `http_audit_retention_days`.

### 7.4 Triển khai (thứ tự)
1. Merge và apply PR hạ tầng (log group, cảnh báo, IAM, lifecycle) **trước**.
2. Chạy SSM document `<prefix>-configure-runtime` để tạo `/var/log/tami-erp` (uid 1000), cấu hình agent, logrotate. Instance đang chạy **không** tự nhận user-data mới.
3. Deploy backend. Không có migration schema.
4. Kiểm tra: gọi một thao tác ghi, thấy dòng trong `/<prefix>/http-audit` sau ~1 phút; kiểm tra cảnh báo `IncomingBytes` ở trạng thái OK.
5. Lần chạy đầu của job dọn sẽ lưu + xoá toàn bộ dòng cũ hơn 180 ngày trong `http_audit_logs`. Nếu bảng lớn, theo dõi dòng log `http_audit_purge`.

Nếu triển khai backend trước hạ tầng: app thấy không ghi được `/var/log/tami-erp` và tự chuyển sang stdout, không mất log. Job dọn thất bại ở bước lưu (thiếu quyền) thì không xoá gì.

## 8. Chi phí
Ước tính (giả định, chưa đo; ingest ~0,50 USD/GB): 3k/10k/30k request ghi/ngày khoảng 0,06 / 0,27 / 2,1 USD mỗi tháng. Kiểm soát bằng trần 8 KB/dòng, retention 90 ngày,
cảnh báo `IncomingBytes` 200 MB/ngày và budget CloudWatch 10 USD/tháng (xem tài liệu hạ tầng).

## 9. Giới hạn đã biết
- Mất log tầng 3 khi CloudWatch/agent lỗi kéo dài hoặc ổ đĩa đầy là có thể; sự kiện quan trọng vẫn còn trong Postgres.
- `maxsize` của logrotate chỉ kiểm tra khi logrotate chạy (hằng ngày).
- Số dòng/kích thước thật của `http_audit_logs` trên prod chưa đo; số liệu chi phí là ước tính.
- Màn hình "Nhật ký hệ thống" không còn hiện thao tác nghiệp vụ thông thường (tạo/sửa Style, PO...). Xem lịch sử bản ghi qua drawer lịch sử (tầng 1), xem kỹ thuật qua CloudWatch.
