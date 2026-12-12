# Môi trường dev và prod

| | local | dev | prod |
|---|---|---|---|
| Nhánh | tuỳ ý | `dev` | `main` |
| `NODE_ENV` | development | production | production |
| `APP_ENV` | `local` (mặc định) | `dev` | `prod` |
| Triển khai | máy cá nhân | tự động khi merge vào `dev` | tự động khi merge vào `main`, qua GitHub environment `prod` |
| AWS | không | account dev | account **riêng** của prod |

`NODE_ENV` giống nhau ở dev và prod nên chỉ `APP_ENV` cho biết đang ở môi trường nào. Giá trị do Terraform cấp cho container (xem repo `infra`).

## Ứng dụng tự kiểm tra khi khởi động
Với `NODE_ENV=production`, app **không chạy** nếu:
- thiếu `APP_ENV` hoặc không phải `dev`/`prod`;
- thiếu cấu hình SMTP hoặc `FRONTEND_URL` (cả dev và prod).

Riêng `APP_ENV=prod` còn từ chối nếu: `JWT_SECRET` ngắn hơn 32 ký tự hoặc còn giá trị mẫu, `FRONTEND_URL` không phải `https://`, có `AWS_S3_ENDPOINT` (S3 giả lập), hoặc có `SEED_TEST_ACCOUNT_PASSWORD`.

## Script dữ liệu mẫu bị chặn ở prod
`seed:auth`, `seed:master-data`, `seed:po-demo`, `seed:fit-bom-demo` từ chối chạy khi `APP_ENV=prod` (hoặc `NODE_ENV=production` mà chưa có `APP_ENV`). Ngoại lệ có chủ đích: chạy đúng một lần với `ALLOW_PROD_SCRIPT=<tên script>`.
Các script cần ở prod (`bootstrap-default-accounts`, migration) không bị chặn.

## Quy trình phát hành
1. Làm việc trên nhánh con, PR vào `dev`. CI xanh mới merge. Merge tự deploy lên **dev**.
2. Kiểm thử trên dev.
3. Khi sẵn sàng phát hành, mở PR `dev` → `main`. Merge tự deploy lên **prod**, sau khi người được chỉ định duyệt ở GitHub environment `prod`.
4. Hotfix: nhánh từ `main`, PR vào `main`, sau đó merge ngược `main` vào `dev`.
5. Quay lui: chạy lại workflow Deploy trên commit trước (image được deploy theo digest).

## Migration
Migration chạy cùng deploy và áp cho dev trước prod nên phải **tương thích ngược** (thêm cột/bảng; bước xoá hoặc đổi tên tách thành bản phát hành sau). Không dùng `migration:revert` trên prod; sửa tiến bằng migration mới.

## Thiết lập một lần (ngoài code)
- GitHub environment `prod` của repo này: bật required reviewers, giới hạn deploy cho nhánh `main`, đặt variables `AWS_ROLE_ARN`, `AWS_REGION`, `DEPLOYMENT_CONFIG_PARAMETER` theo output Terraform của account prod.
- Bảo vệ nhánh `main` giống `dev` (bắt buộc PR, review, CI xanh).
- Workflow deploy đã kiểm tra account, region và environment của role khớp với `TARGET_ENV` trước khi deploy, nên cấu hình sai sẽ dừng thay vì deploy nhầm sang dev.
