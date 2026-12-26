# 02 — Đặc Tả Cơ Sở Dữ Liệu, Migration & Phân Quyền Dữ Liệu (RBAC + Workshop Scoping)

> **Thuộc bộ tài liệu:** Đặc tả Chuẩn Phân hệ Kế Hoạch Sản Xuất (`erp-be` + `FE-TAMI`)  
> **Chỉ mục tổng:** [00_khsx_master_index.md](./00_khsx_master_index.md)  
> **Tài liệu liên quan:** [01 — Nghiệp vụ & Công thức](./01_khsx_business_rules_and_formulas.md) · [03 — API & Realtime](./03_khsx_api_and_realtime_spec.md) · [04 — Frontend UX](./04_khsx_frontend_ux_spec.md)

---

## 1. Sơ Đồ Quan Hệ Thực Thể (ERD)

```mermaid
erDiagram
    users ||--o{ user_roles : "has"
    roles ||--o{ user_roles : "assigned_to"
    roles ||--o{ role_permissions : "grants"
    permissions ||--o{ role_permissions : "granted_via"

    users ||--o{ user_workshops : "manages_workshops"
    workshops ||--o{ user_workshops : "managed_by_nvkh"
    users ||--o{ user_workshops : "assigned_by"

    purchase_orders ||--o{ purchase_order_products : "contains"
    purchase_order_products ||--o{ purchase_order_product_colors : "has_colors"
    purchase_order_product_colors ||--o{ purchase_order_product_color_sizes : "has_sizes"

    purchase_order_products ||--o{ production_plans : "scheduled_in"
    workshops ||--o{ production_plans : "executes"
    users ||--o{ production_plans : "created_by"
    production_plans ||--o{ production_plan_days : "daily_breakdown"

    users {
        uuid id PK
        varchar email
        varchar full_name
        record_status status
        timestamptz deleted_at
    }
    workshops {
        uuid id PK
        varchar workshop_code UK
        varchar name
        int daily_capacity
        record_status status
    }
    user_workshops {
        uuid user_id PK,FK
        uuid workshop_id PK,FK
        uuid assigned_by FK
        timestamptz created_at
    }
    production_plans {
        uuid id PK
        uuid product_id FK
        uuid workshop_id FK
        smallint plan_month
        smallint plan_year
        int planned_quantity
        date start_date
        date end_date
        text note
        bigint row_version
        uuid created_by FK
        uuid updated_by FK
        timestamptz created_at
        timestamptz updated_at
    }
    production_plan_days {
        uuid id PK
        uuid production_plan_id FK
        date plan_date
        int planned_quantity
        int actual_quantity
        boolean is_manual_override
    }
```

---

## 2. Đặc Tả Chi Tiết Các Bảng Dữ Liệu

### 2.1. Bảng `production_plans` (Đã có trong Canonical Schema — Bổ sung củng cố)
Khởi tạo sẵn tại [`1730000000000-CreateCanonicalSchema.ts`](../../src/database/migrations/1730000000000-CreateCanonicalSchema.ts) & [`ProductionPlan.entity.ts`](../../src/features/production/entities/ProductionPlan.entity.ts).

| Cột | Kiểu PostgreSQL | Null | Mặc định | Ràng buộc / Ghi chú |
| :--- | :--- | :-: | :--- | :--- |
| `id` | `uuid` | NO | `gen_random_uuid()` | Primary Key |
| `product_id` | `uuid` | NO | — | FK $\to$ `purchase_order_products(id) ON DELETE RESTRICT` |
| `workshop_id` | `uuid` | **NO** *(cần `SET NOT NULL`)* | — | FK $\to$ `workshops(id) ON DELETE RESTRICT`. **Bắt buộc `NOT NULL`** để đảm bảo khóa duy nhất `uq_product_plan_period` không bị lách bởi `NULL != NULL` và để Workshop Scoping NVKH luôn chặt chẽ. |
| `plan_month` | `smallint` | NO | — | `CHECK (plan_month BETWEEN 1 AND 12)` |
| `plan_year` | `smallint` | NO | — | `CHECK (plan_year BETWEEN 2000 AND 2200)` |
| `planned_quantity` | `integer` | NO | — | `CHECK (planned_quantity >= 0)`. SL mục tiêu ban đầu tự do TPKH nhập cho dòng xưởng/tháng này. |
| `start_date` | `date` | YES | `NULL` | Ngày bắt đầu dự kiến chạy trong tháng (`YYYY-MM-DD`). |
| `end_date` | `date` | YES | `NULL` | Ngày kết thúc dự kiến chạy trong tháng. `CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)`. |
| `note` | `text` | YES | `NULL` | Ghi chú nghiệp vụ dòng kế hoạch. |
| `row_version` *(bổ sung)* | `bigint` | NO | `1` | Optimistic locking chống ghi đè đồng thời (đồng bộ với `purchase_orders` và `purchase_order_products`). |
| `created_by` | `uuid` | YES | `NULL` | FK $\to$ `users(id) ON DELETE SET NULL` |
| `updated_by` *(bổ sung)* | `uuid` | YES | `NULL` | FK $\to$ `users(id) ON DELETE SET NULL` |
| `created_at` | `timestamptz` | NO | `now()` | Thời điểm tạo |
| `updated_at` | `timestamptz` | NO | `now()` | Thời điểm cập nhật cuối |

**Constraints & Indexes trên `production_plans`:**
- `CONSTRAINT uq_product_plan_period UNIQUE (product_id, workshop_id, plan_year, plan_month)` *(sẵn có)*
- `CONSTRAINT ck_plan_dates CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)` *(sẵn có)*
- `INDEX ix_plan_period ON production_plans (plan_year, plan_month, workshop_id, id)` *(sẵn có)*
- `INDEX ix_plan_product_id ON production_plans (product_id)` *(bổ sung — tối ưu tổng hợp đa xưởng/đa tháng của cùng mã sản phẩm PO)*
- `INDEX ix_plan_workshop_period ON production_plans (workshop_id, plan_year, plan_month)` *(bổ sung — tối ưu truy vấn scoped theo danh sách xưởng của NVKH)*

---

### 2.2. Bảng `production_plan_days` (Đã có trong Canonical Schema)
Khởi tạo sẵn tại [`ProductionPlanDay.entity.ts`](../../src/features/production/entities/ProductionPlanDay.entity.ts).

| Cột | Kiểu PostgreSQL | Null | Mặc định | Ràng buộc / Ghi chú |
| :--- | :--- | :-: | :--- | :--- |
| `id` | `uuid` | NO | `gen_random_uuid()` | Primary Key |
| `production_plan_id` | `uuid` | NO | — | FK $\to$ `production_plans(id) ON DELETE CASCADE` |
| `plan_date` | `date` | NO | — | Ngày lịch chuẩn ISO `YYYY-MM-DD`. Phải thuộc đúng `(plan_year, plan_month)` của dòng `production_plans` cha (kiểm tra ở tầng Service + DTO). |
| `planned_quantity` | `integer` | NO | `0` | `CHECK (planned_quantity >= 0)`. Sản lượng mục tiêu của ngày. |
| `actual_quantity` | `integer` | NO | `0` | `CHECK (actual_quantity >= 0)`. Sản lượng thực tế xưởng đạt được trong ngày. |
| `is_manual_override` | `boolean` | NO | `false` | `true` nếu TPKH chỉnh sửa tay `planned_quantity` ngày này $\to$ Dynamic Engine không được tự ghi đè. |

**Constraints & Indexes:**
- `CONSTRAINT uq_production_plan_day UNIQUE (production_plan_id, plan_date)` *(sẵn có)*
- `INDEX ix_plan_day_date ON production_plan_days (plan_date, production_plan_id)` *(sẵn có)*

> **Quy tắc lưu trữ dòng ngày (Sparse vs Full):**  
> Chỉ cần lưu các ngày có `planned_quantity > 0 OR actual_quantity > 0 OR is_manual_override = true` (hoặc cập nhật về `0` với dòng đã tồn tại). Không bắt buộc lưu 30–31 dòng toàn số `0` cho mọi kế hoạch — giúp giảm 50–70% kích thước bảng và tăng tốc truy vấn đa tháng (3 tháng / 12 tháng).

---

### 2.3. Bảng MỚI `user_workshops` (Phân công Xưởng cho NVKH — Quan hệ Nhiều–Nhiều)

Để đáp ứng yêu cầu: *"NVKH chỉ nhập và xem được các xưởng được chỉ định (VD 1 NVKH quản lý 5/15 xưởng thì chỉ thấy 5 xưởng đang quản lý, không xem được toàn bộ xưởng); TPKH toàn quyền"*, ta tạo bảng trung gian **`user_workshops`**:

| Cột | Kiểu PostgreSQL | Null | Mặc định | Ràng buộc / Ghi chú |
| :--- | :--- | :-: | :--- | :--- |
| `user_id` | `uuid` | NO | — | PK (phần 1), FK $\to$ `users(id) ON DELETE CASCADE` |
| `workshop_id` | `uuid` | NO | — | PK (phần 2), FK $\to$ `workshops(id) ON DELETE CASCADE` |
| `assigned_by` | `uuid` | YES | `NULL` | FK $\to$ `users(id) ON DELETE SET NULL` (người TPKH/SA thực hiện phân công) |
| `created_at` | `timestamptz` | NO | `now()` | Thời điểm phân công |

**Constraints & Indexes:**
- `PRIMARY KEY (user_id, workshop_id)` — tự động đánh index tìm nhanh danh sách xưởng của 1 `user_id`.
- `INDEX ix_user_workshops_workshop ON user_workshops (workshop_id)` — tìm nhanh các NVKH đang phụ trách 1 xưởng (hữu ích cho SSE fan-out và hiển thị danh sách phụ trách trên từng xưởng).

**Quy tắc nghiệp vụ của `user_workshops`:**
1. **Chỉ áp dụng scoping cho role `NVKH`**:
   - Khi gán xưởng qua API `PUT /production-plans/workshop-assignments/:userId`, BE kiểm tra tài khoản đích phải đang có `role.code = 'NVKH'` và `deleted_at IS NULL` (nếu gán cho `TPKH` hoặc `SA` sẽ trả `400 TARGET_USER_NOT_NVKH` vì `TPKH`/`SA` mặc định toàn quyền tất cả xưởng).
   - Một xưởng có thể có `0`, `1` hoặc nhiều `NVKH` cùng phụ trách (VD chia ca hoặc người thay thế nghỉ phép).
   - Một `NVKH` có thể phụ trách `0..N` xưởng (VD `5/15` xưởng). Nếu `0` xưởng $\to$ NVKH vào trang KHSX sẽ thấy trạng thái rỗng lịch sự (*"Bạn chưa được phân công phụ trách xưởng nào. Vui lòng liên hệ Trưởng phòng Kế hoạch."*) và không xem được dữ liệu xưởng nào.
2. **Đổi Role của User**:
   - Nếu `SA` đổi role của 1 user từ `NVKH` sang role khác (hoặc khóa/xóa mềm user), hệ thống có thể giữ nguyên hoặc dọn `user_workshops`; quan trọng nhất là Policy luôn kiểm tra `user.roleCode` hiện hành trước khi đọc `user_workshops`.
3. **Cập nhật Unit Test Schema**:
   - Tạo entity `UserWorkshop` trong `src/features/production/entities/UserWorkshop.entity.ts` và thêm vào `PRODUCTION_ENTITIES`.
   - Cập nhật [`src/database/entities.metadata.spec.ts`](../../src/database/entities.metadata.spec.ts): `expect(entities).toHaveLength(63)` và `expect(new Set(tables).size).toBe(63)`, bổ sung `'user_workshops'` vào danh sách bảng kiểm chứng.

---

## 3. Kế Hoạch Migrations (`erp-be`)

`erp-be` tắt `synchronize: true` — mọi thay đổi DB đi qua TypeORM Migration có đầy đủ `up()` và `down()`.

### Migration 1: `CreateProductionPlanScopingAndHardening`
```sql
-- 1. Củng cố production_plans (chắc chắn workshop_id NOT NULL + thêm updated_by & row_version)
ALTER TABLE production_plans
  ALTER COLUMN workshop_id SET NOT NULL,
  ADD COLUMN IF NOT EXISTS updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS row_version bigint NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS ix_plan_product_id
  ON production_plans (product_id);

CREATE INDEX IF NOT EXISTS ix_plan_workshop_period
  ON production_plans (workshop_id, plan_year, plan_month);

-- 2. Tạo bảng phân công xưởng cho NVKH (N-N)
CREATE TABLE IF NOT EXISTS user_workshops (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workshop_id uuid NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  assigned_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, workshop_id)
);

CREATE INDEX IF NOT EXISTS ix_user_workshops_workshop
  ON user_workshops (workshop_id);
```

### Migration 2: `AddProductionPlanPermissions`
Theo đúng pattern chuẩn của [`1740000000045-AddDocumentLibraryPermissions.ts`](../../src/database/migrations/1740000000045-AddDocumentLibraryPermissions.ts):

| Permission Code | Mô tả | Roles được cấp mặc định |
| :--- | :--- | :--- |
| `production_plans.view` | Xem Kế hoạch Sản xuất (theo phạm vi xưởng của vai trò) | `SA`, `TPKH`, `NVKH`, `DIRECTOR`, `ACCOUNTING`, `RD` |
| `production_plans.manage` | Tạo, sửa, xóa kế hoạch, điều phối động, chuyển xưởng, nhập Excel | `SA`, `TPKH` |
| `production_plans.actuals.update` | Nhập / cập nhật sản lượng thực tế hàng ngày theo xưởng phụ trách | `SA`, `TPKH`, `NVKH` |
| `production_plans.export` | Xuất báo cáo Excel Kế hoạch Sản xuất (theo phạm vi xưởng) | `SA`, `TPKH`, `NVKH`, `DIRECTOR`, `ACCOUNTING` |
| `production_plans.assignments.manage` | Phân công danh sách xưởng phụ trách cho Nhân viên Kế hoạch (`NVKH`) | `SA`, `TPKH` |

> **Lưu ý về vai trò `IT`**: Vai trò `IT` chỉ quản trị khu vực `/it/*` (quản lý user & hệ thống), không được cấp các quyền nghiệp vụ `production_plans.*` (nhất quán với `canAccessItArea` trong `FE-TAMI`).

---

## 4. Ma Trận Phân Quyền Toàn Diện (RBAC + Data Scoping)

### 4.1. Ma trận Hành động theo Vai trò

| Hành động / Tính năng | `SA` | `TPKH` | `NVKH` (chỉ trong xưởng được gán) | `DIRECTOR` / `ACCOUNTING` | `RD` | `IT` |
| :--- | :-: | :-: | :-: | :-: | :-: | :-: |
| Xem danh sách xưởng trên KHSX | **Tất cả** | **Tất cả** | **Chỉ xưởng trong `user_workshops`** | Tất cả | Tất cả | Không |
| Xem bảng Timeline KHSX, KPI, Tiến độ Xanh/Vàng/Đỏ | **Tất cả** | **Tất cả** | **Chỉ xưởng được gán** | Tất cả | Tất cả | Không |
| Mở chế độ TV Xưởng (Fullscreen) | Tất cả xưởng | Tất cả xưởng | **Chỉ xưởng được gán** | Tất cả xưởng | Tất cả xưởng | Không |
| Tạo mới / Sửa kế hoạch (`plannedQuantity`, `startDate`, `endDate`, `note`, `days.planned`) | Có | Có | **Không (`403`)** | Không | Không | Không |
| Xóa kế hoạch (chưa có `actual` hoặc có `actual` kèm xác nhận 2 lớp `?force=true`) | Có | Có | **Không (`403`)** | Không | Không | Không |
| Khóa / Mở khóa ô ngày (`isManualOverride`) | Có | Có | **Không (`403`)** | Không | Không | Không |
| Nhập / Sửa sản lượng thực tế (`actual_quantity`) | Tất cả xưởng (mọi ngày) | Tất cả xưởng (mọi ngày) | **Chỉ xưởng được gán (`plan_date <= todayVN`)** | Không | Không | Không |
| Máy tính dự báo (`forecast` chỉ đọc) | Có | Có | Có (chỉ trên dòng thuộc xưởng được gán) | Có | Không | Không |
| Điều chỉnh động (`recalculate`, `redistribute`, `Spillover`) | Có | Có | **Không (`403`)** | Không | Không | Không |
| Chuyển xưởng (`transfer-workshop`) | Có | Có | **Không (`403`)** | Không | Không | Không |
| Nhập Excel (Import / Dry-run) | Có | Có | **Không (`403`)** | Không | Không | Không |
| Xuất Excel (Export) | Tất cả | Tất cả | **Chỉ xưởng được gán** | Tất cả | Không | Không |
| Phân công xưởng cho `NVKH` | Có | Có | **Không (`403`)** | Không | Không | Không |
| Xem lịch sử chỉnh sửa (Audit History) của 1 dòng KHSX | Tất cả | Tất cả | **Chỉ dòng thuộc xưởng được gán** | Tất cả | Tất cả | Không |

### 4.2. Kiến trúc Thực thi Workshop Scoping (Zero-Leakage Guarantee)

Mọi endpoint KHSX đều gọi qua một resolver duy nhất **`ProductionPlansPolicy.resolveWorkshopScope(user: RequestUser)`**:

```ts
export type WorkshopAccessScope =
  | { mode: 'ALL' }
  | { mode: 'SCOPED'; workshopIds: string[] };
```

- **Quy tắc giải quyết Scope**:
  1. Nếu `user.roleCode === 'NVKH'` $\Rightarrow$ truy vấn trực tiếp DB `SELECT workshop_id FROM user_workshops WHERE user_id = $1` $\Rightarrow$ trả `{ mode: 'SCOPED', workshopIds }`.
  2. Các role khác đã vượt qua `@Auth('production_plans.view')` (`SA`, `TPKH`, `DIRECTOR`, `ACCOUNTING`, `RD`) $\Rightarrow$ trả `{ mode: 'ALL' }`.
  3. **Tuyệt đối KHÔNG lưu `workshopIds` vào JWT payload**, để khi `TPKH`/`SA` thêm hoặc thu hồi xưởng của một `NVKH`, thay đổi có hiệu lực **ngay lập tức (0 giây trễ)** mà không phải chờ JWT hết hạn 15 phút!

- **Thực thi bắt buộc trên toàn bộ 6 bề mặt hệ thống**:

| Bề mặt | Cơ chế thực thi Scoping cho `NVKH` | Xử lý khi vi phạm |
| :--- | :--- | :--- |
| **1. Danh sách & Tìm kiếm** (`GET /production-plans`, `/workshops`, `/kpi`) | - Nếu `workshopIds.length === 0`: trả về mảng rỗng + KPI `0` + cờ `hasAssignedWorkshops: false` (không lỗi 500, không sinh `IN ()` lỗi SQL).<br>- Nếu client không truyền filter `workshopId`: tự động chèn `WHERE plan.workshop_id = ANY($assignedIds)`.<br>- Nếu client truyền `workshopId` nằm ngoài `assignedIds`: trả `403 WORKSHOP_ACCESS_DENIED`. | `403 Forbidden` (`WORKSHOP_ACCESS_DENIED`) |
| **2. Xem chi tiết / Nhập thực tế / Dự báo** (`GET /:id`, `PATCH /:id/actuals`, `POST /:id/forecast`) | Tải `plan` từ DB $\to$ kiểm tra `assignedIds.includes(plan.workshopId)`. | `403 Forbidden` (`WORKSHOP_ACCESS_DENIED`) *(không trả chi tiết plan)* |
| **3. Realtime SSE** (`GET /production-plans/events`) | Mỗi kết nối SSE lưu `userId` và `roleCode`. Khi có sự kiện mutation trên xưởng `W` (hoặc chuyển xưởng từ `W1` sang `W2`):<br>- Với client `ALL`: đẩy sự kiện.<br>- Với client `NVKH`: kiểm tra `W` có nằm trong `user_workshops` hiện tại của `userId` hay không; **tuyệt đối không gửi sự kiện của xưởng ngoài phạm vi**.<br>- Khi `PUT /workshop-assignments/:userId` cập nhật danh sách xưởng của `NVKH`: đẩy riêng 1 sự kiện đặc biệt `scope:updated` cho đúng `userId` đó để FE tự refetch toàn bộ danh sách xưởng & kế hoạch! | Không rò rỉ dữ liệu cross-workshop qua SSE |
| **4. Xuất Excel** (`GET /production-plans/export`) | Áp dụng chính xác bộ lọc `WorkshopAccessScope` như `GET /production-plans`. File `.xlsx` xuất ra chỉ chứa các xưởng được gán. | `403 Forbidden` nếu cố truyền `workshopId` ngoài scope |
| **5. Lịch sử Audit** (`GET /audit/history?aggregateType=ProductionPlan&aggregateId=...`) | Bổ sung kiểm tra trong `AuditService.findEntityHistory`: khi `aggregateType === 'ProductionPlan'` và `roleCode === 'NVKH'`, kiểm tra `production_plans.workshop_id` của `aggregateId` (hoặc `workshopId` trong snapshot lịch sử nếu plan đã bị xóa) có thuộc `user_workshops` của `userId` không. | `403 Forbidden` |
| **6. Danh mục Xưởng dùng chung (`GET /workshops`)** | **KHÔNG sửa** hành vi của `GET /workshops` (vì module Master Data / PO / BOM khác có thể cần tra cứu danh mục xưởng chung). Thay vào đó, màn hình KHSX sử dụng riêng **`GET /production-plans/workshops`** đã áp dụng `WorkshopAccessScope` + đếm số dòng kế hoạch / công suất thực tế trong kỳ! | Tách bạch tuyệt đối, không gây ảnh hưởng dây chuyền (side effect) |

---

## 5. Tích Hợp Kiểm Toán (`AuditService` & `HttpAuditClassifier`)

### 5.1. Đăng ký `ENTITY_AUDIT_CONFIG` & `HISTORY_VIEW_PERMISSIONS`
Bổ sung vào [`src/features/audit/entity-audit.config.ts`](../../src/features/audit/entity-audit.config.ts):

- **`ProductionPlan`**:
  - `HISTORY_VIEW_PERMISSIONS`: `'production_plans.view'` (kèm kiểm tra `WorkshopAccessScope` trong `AuditService`).
  - `fieldLabels`:
    - `workshopId` / `workshopName`: `'Xưởng sản xuất'`
    - `planMonth`: `'Tháng kế hoạch'`
    - `planYear`: `'Năm kế hoạch'`
    - `plannedQuantity`: `'SL kế hoạch ban đầu'`
    - `startDate`: `'Ngày bắt đầu'`
    - `endDate`: `'Ngày kết thúc'`
    - `note`: `'Ghi chú'`
    - `plannedQuantityDay` *(dùng với `splitBulkFieldName` dạng `"2026-04-15::plannedQuantityDay"`) *: `'Kế hoạch ngày'`
    - `actualQuantityDay` *(dùng dạng `"2026-04-15::actualQuantityDay"`) *: `'Thực tế ngày'`
    - `isManualOverrideDay` *(dùng dạng `"2026-04-15::isManualOverrideDay"`) *: `'Khóa tay ngày'`
    - `transferredOutQuantity`: `'SL chuyển đi'`
    - `transferredInQuantity`: `'SL nhận chuyển'`
    - `deletedActualTotal`: `'Tổng SL thực tế bị xóa'`
- **`UserWorkshopAssignment`**:
  - `HISTORY_VIEW_PERMISSIONS`: `'production_plans.assignments.manage'`
  - `fieldLabels`:
    - `workshopNames`: `'Danh sách xưởng phụ trách'`

> [!NOTE]
> **Ràng buộc `ck_audit_reason` của PostgreSQL trong `erp-be`:**  
> Bảng `audit_events` có constraint `CHECK (event_type NOT IN ('updated','deleted','status_changed','approved','rejected','role_changed') OR nullif(btrim(reason),'') IS NOT NULL)`.  
> Do đó, mọi lời gọi `auditService.recordEntityEvent(...)` cho `updated` / `deleted` trong module `production-plans` **bắt buộc luôn truyền `reason` khác rỗng** (ví dụ: `"Cập nhật kế hoạch ngày"`, `"Nhập sản lượng thực tế xưởng"`, `"Xóa kế hoạch (đã xác nhận mất dữ liệu thực tế: 320 sp)"`, `"Chuyển xưởng từ Xưởng A sang Xưởng B"`, `"Tái phân bổ động + tràn tháng"`).

### 5.2. Đăng ký `http-audit-classifier.ts`
Bổ sung vào [`src/features/audit/http-audit-classifier.ts`](../../src/features/audit/http-audit-classifier.ts):
- `RESOURCE_LABELS`:
  - `'production-plans': 'Kế hoạch sản xuất'`
  - `'workshop-assignments': 'Phân công xưởng NVKH'`
- `KEYWORD_ACTIONS`:
  - `'recalculate': 'sync'`
  - `'redistribute': 'sync'`
  - `'transfer-workshop': 'forward'`
  - `'actuals': 'update'`
  - `'import': 'upload'`
- `shouldSkipHttpAudit`: bỏ qua segment `'forecast'` (vì `POST /production-plans/:id/forecast` là phép tính giả lập chỉ đọc, người dùng kéo thanh trượt máy tính A/B sẽ gọi nhiều lần, không làm rác bảng `http_audit_logs`).
