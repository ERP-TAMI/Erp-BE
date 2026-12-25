# 03 — Đặc Tả Hợp Đồng API (REST), Realtime SSE & Nhập/Xuất Excel

> **Thuộc bộ tài liệu:** Đặc tả Chuẩn Phân hệ Kế Hoạch Sản Xuất (`erp-be` + `FE-TAMI`)  
> **Chỉ mục tổng:** [00_khsx_master_index.md](./00_khsx_master_index.md)  
> **Tài liệu liên quan:** [01 — Nghiệp vụ & Công thức](./01_khsx_business_rules_and_formulas.md) · [02 — Database & RBAC](./02_khsx_database_and_rbac_spec.md) · [04 — Frontend UX](./04_khsx_frontend_ux_spec.md)

---

## 1. Quy Ước Chung (Khớp 100% Với `erp-be` & `FE-TAMI`)

- **Base path ở `erp-be`**: `@Controller('production-plans')` (không có global prefix `/api` trên NestJS; `FE-TAMI` gọi qua `apiClient` với `baseURL: "/api"` được Vite/Nginx proxy rewrite bỏ `/api`).
- **Xác thực**: Header `Authorization: Bearer <accessToken>` (15 phút, refresh tự động qua HttpOnly cookie `refresh_token`).
- **Chuẩn ngày & múi giờ**: Mọi trường ngày là chuỗi ISO date **`YYYY-MM-DD`** theo lịch Việt Nam **`Asia/Ho_Chi_Minh`** (không truyền timestamp kèm giờ cho `planDate`, `startDate`, `endDate`).
- **Chuẩn Error Response** (do [`HttpExceptionFilter`](../../src/common/filters/http-exception.filter.ts) trả về và [`apiError.ts`](../../../FE-TAMI/src/lib/apiError.ts) đọc):
```json
{
  "statusCode": 409,
  "code": "PLAN_HAS_ACTUAL_PRODUCTION",
  "timestamp": "2026-12-19T09:15:00.000Z",
  "path": "/production-plans/550e8400-e29b-41d4-a716-446655440000",
  "message": "Kế hoạch này đã có 320 sản phẩm thực tế trong 6 ngày tại Xưởng A. Xóa sẽ làm mất toàn bộ dữ liệu lịch sử sản xuất xưởng.",
  "details": {
    "planId": "550e8400-e29b-41d4-a716-446655440000",
    "productCode": "A01-TSHIRT",
    "workshopName": "Xưởng A",
    "planYear": 2026,
    "planMonth": 4,
    "totalActualQuantity": 320,
    "daysWithActualCount": 6
  }
}
```

---

## 2. Danh Mục Tổng Hợp Toàn Bộ 21 Endpoints

| # | Method & Path | Permission (`@Auth`) | Workshop Scope | Mục đích |
| :-: | :--- | :--- | :--- | :--- |
| 1 | `GET /production-plans/my-scope` | `production_plans.view` | Theo user | Lấy phạm vi xưởng, cờ quyền UI & `todayVN` |
| 2 | `GET /production-plans/workshops` | `production_plans.view` | **Scoped NVKH** | Danh sách xưởng trong phạm vi kèm thống kê kỳ |
| 3 | `GET /production-plans/po-products` | `production_plans.manage` | All (`SA`/`TPKH`) | Tra cứu sản phẩm PO hợp lệ để lên KHSX |
| 4 | `GET /production-plans/workshop-assignments` | `production_plans.assignments.manage` | All (`SA`/`TPKH`) | Danh sách `NVKH` & xưởng đang được phân công |
| 5 | `PUT /production-plans/workshop-assignments/:userId` | `production_plans.assignments.manage` | All (`SA`/`TPKH`) | Gán / cập nhật danh sách xưởng phụ trách cho 1 `NVKH` |
| 6 | `GET /production-plans` | `production_plans.view` | **Scoped NVKH** | Lấy lưới Timeline KHSX (1m/3m/12m), metrics Xanh/Vàng/Đỏ & KPI |
| 7 | `GET /production-plans/:id` | `production_plans.view` | **Scoped NVKH** | Chi tiết 1 dòng KHSX + các dòng cùng `productId` |
| 8 | `POST /production-plans` | `production_plans.manage` | All (`SA`/`TPKH`) | Tạo mới 1 dòng KHSX (rải tự động hoặc nhập ngày tay) |
| 9 | `POST /production-plans/batch` | `production_plans.manage` | All (`SA`/`TPKH`) | Tạo/cập nhật nhiều tháng liên tiếp (`+ Tháng tiếp theo`) |
| 10 | `PATCH /production-plans/:id` | `production_plans.manage` | All (`SA`/`TPKH`) | Sửa đầy đủ dòng KHSX (header + ngày + optimistic lock) |
| 11 | `PATCH /production-plans/:id/days` | `production_plans.manage` | All (`SA`/`TPKH`) | Sửa kế hoạch ngày / khóa / mở khóa `isManualOverride` |
| 12 | `PATCH /production-plans/:id/actuals` | `production_plans.actuals.update` | **Scoped NVKH** | Nhập/cập nhật sản lượng thực tế theo ngày |
| 13 | `DELETE /production-plans/:id` | `production_plans.manage` | All (`SA`/`TPKH`) | Xóa dòng KHSX (2 lớp xác nhận `?force=true` nếu có `actual`) |
| 14 | `POST /production-plans/:id/recalculate` | `production_plans.manage` | All (`SA`/`TPKH`) | Tái cân đối nhẹ phần thiếu/dư sang ngày tương lai |
| 15 | `POST /production-plans/:id/forecast` | `production_plans.view` | **Scoped NVKH** | Máy tính dự báo chỉ đọc (4 chế độ, so sánh A/B) |
| 16 | `POST /production-plans/:id/redistribute` | `production_plans.manage` | All (`SA`/`TPKH`) | Tái phân bổ mạnh + tràn tháng (`Spillover`) |
| 17 | `POST /production-plans/:id/transfer-workshop` | `production_plans.manage` | All (`SA`/`TPKH`) | Chuyển toàn phần / một phần sang xưởng đích |
| 18 | `GET /production-plans/events` | `production_plans.view` | **Scoped NVKH** | Kênh SSE realtime đồng bộ bảng & TV Xưởng |
| 19 | `GET /production-plans/export` | `production_plans.export` | **Scoped NVKH** | Xuất Excel `.xlsx` thật (`single` / `merged` / `sheets`) |
| 20 | `GET /production-plans/import/template` | `production_plans.manage` | All (`SA`/`TPKH`) | Tải file Excel mẫu chuẩn cho Import |
| 21 | `POST /production-plans/import` | `production_plans.manage` | All (`SA`/`TPKH`) | Import Excel (hỗ trợ `dryRun=true` xem trước & báo lỗi từng dòng) |

> **Thứ tự khai báo Route trong NestJS Controller**: Các route tĩnh (`/my-scope`, `/workshops`, `/po-products`, `/workshop-assignments`, `/batch`, `/events`, `/export`, `/import/template`, `/import`) **bắt buộc khai báo TRƯỚC** các route động (`/:id`) và tất cả `:id` / `:userId` dùng `ParseUUIDPipe`.

---

## 3. Chi Tiết Hợp Đồng Từng Nhóm API

### Nhóm A — Scope, Xưởng & Tra Cứu Sản Phẩm PO

#### A1. `GET /production-plans/my-scope`
- **Response `200 OK`**:
```json
{
  "todayVN": "2026-04-12",
  "roleCode": "NVKH",
  "scopeMode": "SCOPED",
  "assignedWorkshops": [
    { "id": "w-1", "workshopCode": "AS1", "name": "Xưởng AS1", "dailyCapacity": 500, "status": "active" },
    { "id": "w-2", "workshopCode": "AS2", "name": "Xưởng AS2", "dailyCapacity": 450, "status": "active" }
  ],
  "totalSystemActiveWorkshops": 15,
  "capabilities": {
    "canView": true,
    "canManagePlans": false,
    "canDeletePlans": false,
    "canUpdateActuals": true,
    "canManageAssignments": false,
    "canExport": true,
    "canImport": false,
    "canEditFutureActuals": false,
    "canEditPastActuals": true
  }
}
```
> *Ghi chú*: Với `NVKH`, `totalSystemActiveWorkshops` không lộ danh sách tên xưởng khác, chỉ giúp hiển thị ngữ cảnh (hoặc bỏ nếu muốn tối giản: chỉ cần `assignedWorkshops.length`). Với `SA`/`TPKH`, `scopeMode = "ALL"` và tất cả cờ `capabilities` đều `true`.

#### A2. `GET /production-plans/workshops`
- **Query**: `?year=2026&month=4&includeInactive=false`
- **Hành vi**:
  - `NVKH`: chỉ trả về các xưởng có trong `user_workshops` của user đó.
  - Role `ALL`: trả toàn bộ xưởng `active` (hoặc kèm `inactive` nếu `includeInactive=true` để xem lịch sử cũ).
- **Response `200 OK`**:
```json
{
  "items": [
    {
      "id": "w-1",
      "workshopCode": "AS1",
      "name": "Xưởng AS1",
      "manager": "Nguyễn Văn A",
      "dailyCapacity": 500,
      "status": "active",
      "periodStats": {
        "planCount": 6,
        "totalPlannedQuantity": 4200,
        "totalActualQuantity": 1950,
        "peakDailyPlanned": 480
      }
    }
  ]
}
```

#### A3. `GET /production-plans/po-products`
- **Mục đích**: Cung cấp nguồn sản phẩm PO hợp lệ khi `TPKH`/`SA` tạo kế hoạch mới (chặn `PO.status = 'draft'`, `PO.status = 'cancelled'`, `PO.archived_at IS NOT NULL`, `POP.status = 'cancelled'`).
- **Query**: `?search=A01&poId=<uuid>&onlyUnallocated=false&page=1&limit=30`
- **Response `200 OK`**:
```json
{
  "items": [
    {
      "productId": "pop-uuid-1",
      "purchaseOrderId": "po-uuid-1",
      "poCode": "PO-2026-001",
      "customerPoCode": "CUST-889",
      "customerName": "Uniqlo Japan",
      "poStatus": "in_progress",
      "poDeadline": "2026-05-15",
      "productCode": "A01-TSHIRT",
      "productName": "Áo thun cổ tròn Basic",
      "category": "Áo thun",
      "productStatus": "draft",
      "productDeadline": "2026-05-10",
      "orderQuantity": 900,
      "colorSummary": [
        { "colorName": "Xanh", "totalQuantity": 300, "sizes": [{ "sizeCode": "S", "quantity": 100 }, { "sizeCode": "M", "quantity": 100 }, { "sizeCode": "L", "quantity": 100 }] },
        { "colorName": "Đỏ", "totalQuantity": 600, "sizes": [{ "sizeCode": "S", "quantity": 200 }, { "sizeCode": "M", "quantity": 200 }, { "sizeCode": "L", "quantity": 200 }] }
      ],
      "totalAllocatedAcrossPlans": 400,
      "unallocatedOrderQuantity": 500,
      "existingPlans": [
        { "planId": "plan-1", "workshopId": "w-1", "workshopName": "Xưởng AS1", "planYear": 2026, "planMonth": 4, "plannedQuantity": 400 }
      ]
    }
  ],
  "total": 42,
  "page": 1,
  "limit": 30,
  "totalPages": 2
}
```

---

### Nhóm B — Phân Công Xưởng Cho Nhân Viên Kế Hoạch (`NVKH`)

#### B1. `GET /production-plans/workshop-assignments`
- **Permission**: `production_plans.assignments.manage` (`SA`, `TPKH`).
- **Query**: `?search=nguyen&workshopId=<uuid>`
- **Response `200 OK`**:
```json
{
  "totalActiveWorkshops": 15,
  "workshops": [
    { "id": "w-1", "workshopCode": "AS1", "name": "Xưởng AS1", "dailyCapacity": 500, "status": "active" }
  ],
  "staff": [
    {
      "userId": "u-nvkh-1",
      "fullName": "Trần Thị B",
      "email": "b.tran@tami.vn",
      "status": "active",
      "assignedWorkshopIds": ["w-1", "w-2", "w-3", "w-4", "w-5"],
      "assignedWorkshops": [
        { "id": "w-1", "workshopCode": "AS1", "name": "Xưởng AS1" }
      ],
      "assignedCount": 5
    }
  ]
}
```

#### B2. `PUT /production-plans/workshop-assignments/:userId`
- **Permission**: `production_plans.assignments.manage` (`SA`, `TPKH`).
- **Request Body**:
```json
{
  "workshopIds": ["w-1", "w-2", "w-3", "w-4", "w-5"],
  "reason": "Phân công phụ trách 5 xưởng khu vực A quý 2/2026"
}
```
- **Validate**:
  - `:userId` phải tồn tại, chưa xóa mềm, và có `role.code === 'NVKH'` (nếu không $\to$ `400 TARGET_USER_NOT_NVKH`).
  - Mọi UUID trong `workshopIds` phải tồn tại trong `workshops` (tự khử trùng lặp). Cho phép mảng rỗng `[]` để thu hồi toàn bộ xưởng.
- **Side Effects**:
  - Thay thế đồng bộ các dòng `user_workshops` của `userId` trong 1 transaction.
  - Ghi `AuditService` (`UserWorkshopAssignment`, `reason` mặc định nếu không nhập: `"Cập nhật phân công xưởng cho NVKH"`).
  - Đẩy SSE event `scope:updated` riêng đến tất cả tab đang mở của `userId` đó.
- **Response `200 OK`**: Trả về object staff sau khi cập nhật.

---

### Nhóm C — Truy Vấn Lưới Timeline, CRUD & Nhập Sản Lượng Thực Tế

#### C1. `GET /production-plans`
- **Permission**: `production_plans.view` + **Workshop Scope cho `NVKH`**.
- **Query Params**:
  - `viewMode`: `'1m' | '3m' | '12m'` (mặc định `'1m'`)
  - `year`: `number` (mặc định năm hiện tại theo `Asia/Ho_Chi_Minh`)
  - `month`: `number` (`1..12`, bắt buộc nếu `viewMode` là `1m` hoặc `3m`; với `3m` trả 3 tháng bắt đầu từ `(year, month)` hỗ trợ tự vượt năm `11, 12, 01`; với `12m` trả đủ tháng `1..12` của `year`)
  - `workshopId`: `uuid` (tùy chọn — nếu `NVKH` truyền ID không nằm trong `user_workshops` $\to$ `403 WORKSHOP_ACCESS_DENIED`)
  - `search`: `string` (lọc theo `poCode`, `customerPoCode`, `customerName`, `productCode`, `productName`)
  - `healthStatus`: `'all' | 'green' | 'yellow' | 'red'` (lọc theo trạng thái tiến độ lũy kế dòng)
  - `feasibilityStatus`: `'all' | 'completed' | 'on_track' | 'at_risk' | 'off_track'` (lọc theo khả năng hoàn thành mục tiêu ban đầu)
- **Response `200 OK`** *(Cấu trúc cốt lõi)*:
```json
{
  "meta": {
    "todayVN": "2026-04-12",
    "viewMode": "1m",
    "periods": [{ "year": 2026, "month": 4, "daysInMonth": 30 }],
    "scopeMode": "SCOPED",
    "hasAssignedWorkshops": true
  },
  "summary": {
    "planCount": 12,
    "uniqueProductCount": 9,
    "totalUniqueOrderQuantity": 8500,
    "totalPlannedQuantity": 6200,
    "totalScheduledQuantity": 6150,
    "totalActualQuantity": 3420,
    "overallCompletionRate": 55.16,
    "overallPaceRate": 94.48,
    "overallPaceHealth": "yellow",
    "healthCounts": { "green": 5, "yellow": 4, "red": 2, "neutral": 1 },
    "feasibilityCounts": { "completed": 1, "on_track": 6, "at_risk": 3, "off_track": 2, "not_started": 0 },
    "workshopDailyLoad": {
      "w-1": {
        "dailyCapacity": 500,
        "byDate": {
          "2026-04-13": { "totalPlanned": 520, "totalActual": 0, "isOverCapacity": true }
        }
      }
    }
  },
  "items": [
    {
      "id": "plan-uuid-1",
      "rowVersion": 4,
      "productId": "pop-uuid-1",
      "purchaseOrderId": "po-uuid-1",
      "poCode": "PO-2026-001",
      "customerName": "Uniqlo Japan",
      "poStatus": "in_progress",
      "poDeadline": "2026-05-15",
      "productCode": "A01-TSHIRT",
      "productName": "Áo thun cổ tròn Basic",
      "category": "Áo thun",
      "productStatus": "draft",
      "productDeadline": "2026-05-10",
      "workshopId": "w-1",
      "workshopCode": "AS1",
      "workshopName": "Xưởng AS1",
      "workshopDailyCapacity": 50,
      "workshopStatus": "active",
      "planYear": 2026,
      "planMonth": 4,
      "orderQuantity": 900,
      "totalAllocatedAcrossPlans": 900,
      "unallocatedOrderQuantity": 0,
      "plannedQuantity": 400,
      "scheduledQuantity": 395,
      "scheduleVariance": -5,
      "totalActualQuantity": 180,
      "daysWithActualCount": 6,
      "startDate": "2026-04-06",
      "endDate": "2026-04-20",
      "note": "Ưu tiên giao lô màu Xanh trước",
      "metrics": {
        "completionRateVsInitialPlan": 45.0,
        "completionHealth": "red",
        "cumulativePlannedToDate": 200,
        "cumulativeActualToDate": 180,
        "paceRateToDate": 90.0,
        "paceHealth": "yellow",
        "feasibility": {
          "status": "at_risk",
          "remainingToInitialPlan": 220,
          "remainingWorkingDays": 6,
          "activeProductionDays": 6,
          "avgDailyActual": 30.0,
          "requiredDailyRate": 37,
          "projectedTotal": 360,
          "projectedCompletionRate": 90.0,
          "projectedFinishDate": "2026-04-22",
          "targetEndDate": "2026-04-20",
          "delayWorkingDays": 2,
          "exceedsWorkshopCapacity": false,
          "exceedsProductDeadline": false,
          "exceedsPoDeadline": false,
          "summaryText": "Sấp xỉ mục tiêu ban đầu (dự kiến 360/400 sp = 90%). Cần nâng lên 37 sp/ngày trong 6 ngày làm việc còn lại."
        },
        "productOverall": {
          "orderQuantity": 900,
          "totalPlannedAllPlans": 900,
          "totalActualAllPlans": 310,
          "orderCompletionRate": 34.44,
          "planCount": 3
        }
      },
      "warnings": [],
      "days": [
        {
          "planDate": "2026-04-06",
          "plannedQuantity": 35,
          "actualQuantity": 38,
          "isManualOverride": false,
          "rate": 108.57,
          "health": "green"
        },
        {
          "planDate": "2026-04-07",
          "plannedQuantity": 35,
          "actualQuantity": 30,
          "isManualOverride": true,
          "rate": 85.71,
          "health": "yellow"
        },
        {
          "planDate": "2026-04-08",
          "plannedQuantity": 35,
          "actualQuantity": 25,
          "isManualOverride": false,
          "rate": 71.43,
          "health": "red"
        }
      ]
    }
  ]
}
```

#### C2. `POST /production-plans` & `POST /production-plans/batch`
- **Permission**: `production_plans.manage` (`SA`, `TPKH`).
- **Request Body (`POST /production-plans`)**:
```json
{
  "productId": "pop-uuid-1",
  "workshopId": "w-1",
  "planYear": 2026,
  "planMonth": 4,
  "plannedQuantity": 400,
  "startDate": "2026-04-06",
  "endDate": "2026-04-20",
  "note": "Ưu tiên giao lô màu Xanh trước",
  "distributionMode": "EVEN",
  "dailyCapacityLimit": 50,
  "days": [
    { "planDate": "2026-04-06", "plannedQuantity": 35, "isManualOverride": false }
  ]
}
```
  - Nếu `days` được truyền: lưu chính xác mảng `days` (cho phép `SUM(days.plannedQuantity) !== plannedQuantity`, không ép bằng!).
  - Nếu `days` bỏ trống và truyền `distributionMode` (`EVEN` / `MAX_CAPACITY` / `RAMP_UP`): BE tự động sinh `days` theo đúng công thức Mục 6 Tài liệu 01.
- **Request Body (`POST /production-plans/batch`)** *(cho tính năng `+ Tháng tiếp theo`)*:
```json
{
  "productId": "pop-uuid-1",
  "workshopId": "w-1",
  "months": [
    {
      "planYear": 2026,
      "planMonth": 4,
      "plannedQuantity": 400,
      "startDate": "2026-04-06",
      "endDate": "2026-04-30",
      "note": "Đợt 1",
      "days": [{ "planDate": "2026-04-06", "plannedQuantity": 35, "isManualOverride": false }]
    },
    {
      "planYear": 2026,
      "planMonth": 5,
      "plannedQuantity": 200,
      "startDate": "2026-05-02",
      "endDate": "2026-05-12",
      "note": "Đợt 2",
      "days": [{ "planDate": "2026-05-02", "plannedQuantity": 35, "isManualOverride": false }]
    }
  ]
}
```
  - Thực thi trọn gói trong 1 Transaction: tạo mới các tháng chưa có hoặc cập nhật tháng đã có (nếu truyền `planId` + `rowVersion`); lỗi 1 tháng sẽ rollback toàn bộ.

#### C3. `PATCH /production-plans/:id` & `PATCH /production-plans/:id/days`
- **Permission**: `production_plans.manage` (`SA`, `TPKH`).
- **`PATCH /production-plans/:id`**:
  - Body gồm `rowVersion` (bắt buộc để kiểm tra Optimistic Lock $\to$ nếu lệch trả `409 STALE_PLAN_VERSION`), `plannedQuantity`, `startDate`, `endDate`, `note`, `days[]` (tùy chọn), `reason` (tùy chọn).
  - Không làm mất `actual_quantity` của các ngày cũ khi cập nhật `days`! (UPSERT theo `(production_plan_id, plan_date)`, chỉ cập nhật `planned_quantity` & `is_manual_override`, giữ nguyên `actual_quantity`).
- **`PATCH /production-plans/:id/days`**:
  - Dành cho thao tác sửa nhanh inline từng ô kế hoạch trên bảng chính hoặc mở khóa hàng loạt:
  ```json
  {
    "rowVersion": 4,
    "updates": [
      { "planDate": "2026-04-14", "plannedQuantity": 45, "isManualOverride": true }
    ],
    "unlockDates": ["2026-04-07"],
    "unlockAll": false
  }
  ```

#### C4. `PATCH /production-plans/:id/actuals`
- **Permission**: `production_plans.actuals.update` (`SA`, `TPKH`, `NVKH`).
- **Workshop Scope**: Với `NVKH`, bắt buộc `plan.workshopId ∈ assignedWorkshopIds` (`403 WORKSHOP_ACCESS_DENIED`).
- **Request Body**:
```json
{
  "entries": [
    { "planDate": "2026-04-12", "actualQuantity": 42 }
  ],
  "note": "Xưởng AS1 hoàn thành ca ngày"
}
```
- **Validate**:
  - `actualQuantity` phải là số nguyên `>= 0`.
  - `planDate` phải thuộc đúng `(plan.planYear, plan.planMonth)` (`400 DATE_OUT_OF_PLAN_MONTH`).
  - Với `NVKH`: nếu `planDate > todayVN` $\to$ `400 FUTURE_ACTUAL_NOT_ALLOWED`.
- **Response `200 OK`**: Trả về object dòng kế hoạch đã cập nhật kèm `metrics` (Xanh/Vàng/Đỏ + `feasibility`) tính toán lại tức thì.

#### C5. `DELETE /production-plans/:id`
- **Permission**: `production_plans.manage` (**chỉ `SA` và `TPKH`**).
- **Query**: `?force=false` (mặc định `false`).
- **Logic 2 lớp**:
  1. Kiểm tra `SUM(actual_quantity)` và `COUNT(*) FILTER (WHERE actual_quantity > 0)` của `planId`.
  2. Nếu `totalActualQuantity > 0` VÀ `force !== true` $\to$ trả **`409 Conflict`** với `code: "PLAN_HAS_ACTUAL_PRODUCTION"` và `details` đầy đủ (xem mục 1).
  3. Nếu `totalActualQuantity === 0` HOẶC `force === true`:
     - Trong Transaction: ghi full snapshot (kèm danh sách ngày có `actual_quantity > 0`) vào `AuditService` với `reason` tường minh $\to$ xóa `production_plans` (cascade `production_plan_days`).
     - Phát SSE `plans:deleted`.
     - Trả `200 OK`: `{ "deletedId": "...", "hadActualProduction": true, "deletedActualTotal": 320 }`.

---

### Nhóm D — Dynamic Engine, Dự Báo & Chuyển Xưởng

#### D1. `POST /production-plans/:id/recalculate`
- **Permission**: `production_plans.manage` (`SA`, `TPKH`).
- **Body**: `{ "rowVersion": 4, "overrideLockedDays": false }`
- **Response `200 OK`**: Trả về `plan` sau cập nhật + `recalculationReport` (`shortfallDistributed`, `updatedDates[]`, `skippedLockedDates[]`, `capacityExceededDays[]`).

#### D2. `POST /production-plans/:id/forecast` *(Chỉ đọc — không ghi DB, bỏ qua HTTP Audit)*
- **Permission**: `production_plans.view` + **Workshop Scope cho `NVKH`**.
- **Body**:
```json
{
  "scenarios": [
    { "label": "Kịch bản A (Giữ tốc độ TB)", "mode": "BY_DAILY_RATE", "dailyRate": 30, "includeSundays": false },
    { "label": "Kịch bản B (Tăng ca 2h)", "mode": "BY_OVERTIME", "baseDailyRate": 30, "overtimeHoursPerDay": 2, "hourlyOutput": 5, "includeSundays": false }
  ]
}
```
- **Response `200 OK`**: Mảng `results[]` tương ứng từng kịch bản, mỗi kết quả gồm: `effectiveDailyRate`, `workingDaysNeeded`, `projectedFinishDate`, `spillsIntoNextMonth`, `spilloverMonthCount`, `exceedsPlanEndDate`, `exceedsProductDeadline`, `exceedsPoDeadline`, `capacityUtilizationPercent`, `feasibilityStatus`, `simulatedDays[]`.

#### D3. `POST /production-plans/:id/redistribute`
- **Permission**: `production_plans.manage` (`SA`, `TPKH`).
- **Body**:
```json
{
  "rowVersion": 4,
  "dailyTarget": 40,
  "startDate": "2026-04-13",
  "includeSundays": false,
  "allowSpillover": true,
  "overrideLockedDays": false,
  "cleanupEmptySpilloverMonths": true
}
```
- **Response `200 OK`**:
```json
{
  "primaryPlan": { "...": "..." },
  "affectedSpilloverPlans": [
    { "id": "plan-may-1", "planYear": 2026, "planMonth": 5, "action": "created", "plannedQuantity": 120 }
  ],
  "monthlyWarning": null
}
```
*(Nếu `allowSpillover = false` và còn dư `80` sp cuối tháng, `monthlyWarning` sẽ trả `{ "code": "MONTHLY_OVERFLOW", "unallocatedQuantity": 80, "message": "Còn dư 80 sản phẩm không thể rải hết trong tháng 04/2026 với mức 40 sp/ngày. Hãy bật Tràn tháng hoặc tăng năng suất." }`.)*

#### D4. `POST /production-plans/:id/transfer-workshop`
- **Permission**: `production_plans.manage` (`SA`, `TPKH`).
- **Body**:
```json
{
  "rowVersion": 4,
  "targetWorkshopId": "w-2",
  "transferQuantity": 220,
  "targetYear": 2026,
  "targetMonth": 4,
  "targetStartDate": "2026-04-13",
  "targetEndDate": "2026-04-20",
  "distributionMode": "EVEN",
  "note": "Chuyển phần tồn sang Xưởng AS2 do AS1 quá tải"
}
```
- **Response `200 OK`**: `{ "sourcePlan": { ... }, "targetPlan": { ... }, "targetAction": "created" | "merged" }`.

---

### Nhóm E — Realtime SSE (An Toàn & Lọc Theo Xưởng NVKH)

#### E1. `GET /production-plans/events`
- **Permission**: `production_plans.view`.
- **Xác thực an toàn**: **KHÔNG truyền JWT qua `?token=...`** (tránh lộ token trên access log / browser history). FE sử dụng **`fetch()` streaming** (hoặc `@microsoft/fetch-event-source`) gửi header `Authorization: Bearer <accessToken>`, tự động gọi `triggerRefresh()` khi gặp `401` rồi kết nối lại với backoff (`1s -> 2s -> 5s -> max 30s`).
- **Cấu trúc Event Frame**:
```text
event: plans:actuals_updated
id: evt-1740000123
data: {"event":"plans:actuals_updated","workshopIds":["w-1"],"periods":[{"year":2026,"month":4}],"planIds":["plan-uuid-1"],"actorId":"u-nvkh-1","timestamp":"2026-04-12T10:20:00.000Z"}

: heartbeat 2026-04-12T10:20:30.000Z
```
- **Các loại sự kiện**:
  - `plans:created`, `plans:updated`, `plans:actuals_updated`, `plans:deleted`, `plans:redistributed`, `plans:transferred`, `plans:imported`
  - `scope:updated` *(gửi đích danh `targetUserId` khi TPKH/SA sửa `user_workshops` của một `NVKH`)*
- **Server-side Filtering**:
  - `ProductionPlansSseService` giữ danh sách kết nối `{ connectionId, userId, roleCode, subject }`.
  - Khi phát sự kiện mang `workshopIds`: với mọi kết nối có `roleCode === 'NVKH'`, kiểm tra giao giữa `event.workshopIds` và danh sách xưởng hiện hành trong `user_workshops` của `userId` (có thể cache in-memory theo `userId` và invalidate ngay trong `PUT /workshop-assignments/:userId`). Chỉ đẩy sự kiện nếu có ít nhất 1 xưởng giao nhau!
  - Heartbeat mỗi **`30s`** để giữ kết nối qua Nginx/Reverse Proxy (`X-Accel-Buffering: no`, `Cache-Control: no-cache`, `Connection: keep-alive`).

---

### Nhóm F — Xuất & Nhập Excel Thật (`exceljs`)

#### F1. `GET /production-plans/export`
- **Permission**: `production_plans.export` + **Workshop Scope cho `NVKH`**.
- **Query**: `?format=single_month|merged_timeline|multi_sheets&year=2026&month=4&viewMode=1m&workshopId=<uuid>`
- **Response**: Binary stream `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, header `Content-Disposition: attachment; filename="ke-hoach-san-xuat-2026-04.xlsx"`.
- **Nội dung file Excel**:
  - **Sheet chính** (1 hoặc nhiều sheet theo `format`):
    - Cột cố định: STT, Xưởng, Mã PO, Khách hàng, Mã SP, Tên SP, Tổng đơn PO, KH ban đầu, Đã rải, Thực tế, `% Hoàn thành KH`, `% Tiến độ hiện tại` (tô nền Xanh/Vàng/Đỏ), `Khả năng hoàn thành` (Xanh/Vàng/Đỏ + dự kiến ngày xong), Hạn giao, Ghi chú.
    - Các cột ngày `01..31`: mỗi sản phẩm hiển thị 2 dòng (Dòng 1: `KH`, Dòng 2: `TT` tô màu nền Xanh $\ge 100\%$, Vàng $85\text{–}99.9\%$, Đỏ $< 85\%$; cột Chủ nhật tô nền xám nhạt).
  - **Sheet Tổng hợp (`Tong_Hop_KPI`)**: KPI tổng hợp theo xưởng (chống cộng trùng `orderQuantity`), số dòng Xanh/Vàng/Đỏ, danh sách dòng có nguy cơ trễ (`off_track` / `at_risk`).

#### F2. `GET /production-plans/import/template` & `POST /production-plans/import`
- **Permission**: `production_plans.manage` (`SA`, `TPKH`).
- **Upload Validation**: Kiểm tra file size $\le 10\text{MB}$, extension `.xlsx`, magic bytes qua [`assertAllowedFile`](../../src/common/utils/file-validation.ts).
- **Tham số FormData (`POST /production-plans/import`)**:
  - `file`: tệp `.xlsx`
  - `mode`: `'PATCH'` (chỉ tạo mới hoặc cập nhật các dòng có trong file, **giữ nguyên `actual_quantity` hiện có**) | `'REPLACE_MONTH'` (chỉ được phép với dòng chưa có `actual_quantity > 0`, trừ khi truyền `confirmOverwriteActuals=true`)
  - `dryRun`: `'true' | 'false'` (mặc định `'true'` — khuyến nghị FE luôn gọi `dryRun=true` trước để hiện bảng xem trước số dòng tạo mới / cập nhật / danh sách lỗi từng dòng rồi mới bấm "Xác nhận nhập")
- **Cột chuẩn file Import**: `Mã PO`, `Mã sản phẩm`, `Mã xưởng`, `Năm`, `Tháng`, `SL kế hoạch ban đầu`, `Ngày bắt đầu`, `Ngày kết thúc`, `Ghi chú`, cùng các cột ngày `1..31` (giá trị `planned_quantity`).
- **Response `200 OK` (cả dry-run & thực thi)**:
```json
{
  "dryRun": true,
  "summary": {
    "totalRows": 25,
    "validRows": 23,
    "toCreate": 10,
    "toUpdate": 13,
    "errorRows": 2
  },
  "errors": [
    { "rowNumber": 8, "column": "Mã PO", "code": "PO_DRAFT_NOT_ELIGIBLE", "message": "PO-2026-019 đang ở trạng thái Nháp, chưa được phép lên kế hoạch." },
    { "rowNumber": 14, "column": "Ngày 31", "code": "INVALID_CALENDAR_DATE", "message": "Tháng 04/2026 chỉ có 30 ngày." }
  ],
  "previewItems": [ "...": "..." ]
}
```
  - **Nguyên tắc nguyên tử (All-or-Nothing)**: Khi `dryRun=false`, nếu còn bất kỳ `errors.length > 0`, BE từ chối với `400 IMPORT_VALIDATION_FAILED` và **không ghi bất kỳ dòng nào vào DB**.

---

### Nhóm G — Mở Rộng API Management & Business Dashboard

Bổ sung field tùy chọn `productionProgress` vào [`ManagementDashboardSummaryDto`](../../src/features/management-dashboard/management-dashboard.service.ts) (cho cả `/management/dashboard/summary` và `/dashboard/summary`):
```json
"productionProgress": {
  "activePlanCount": 24,
  "totalPlannedQuantity": 18500,
  "totalActualQuantity": 12400,
  "paceRateToDate": 92.3,
  "paceHealth": "yellow",
  "healthBreakdown": { "green": 11, "yellow": 8, "red": 5 },
  "offTrackCount": 4,
  "atRiskCount": 6
}
```
*(Lưu ý: với `NVKH` xem Business Dashboard `/dashboard/summary`, số liệu `productionProgress` cũng lọc đúng theo `user_workshops` của NVKH đó!)*

---

## 4. Bảng Mã Lỗi Nghiệp Vụ Chuẩn (Business Error Codes)

Tất cả mã lỗi dưới đây được bổ sung vào [`error-code.enum.ts`](../../src/common/enums/error-code.enum.ts) và ánh xạ fallback tại [`FE-TAMI/src/lib/apiError.ts`](../../../FE-TAMI/src/lib/apiError.ts):

| HTTP | `code` | Khi nào xảy ra |
| :-: | :--- | :--- |
| `400` | `PO_DRAFT_NOT_ELIGIBLE` | Cố tạo KHSX cho sản phẩm thuộc PO đang ở trạng thái `draft` (Nháp) |
| `400` | `PO_CANCELLED` / `PO_ARCHIVED` | PO đã hủy hoặc đã lưu trữ |
| `400` | `PRODUCT_CANCELLED` | Sản phẩm PO đã bị hủy (`status = 'cancelled'`) |
| `400` | `WORKSHOP_INACTIVE` | Xưởng đích đang `inactive` |
| `400` | `INVALID_DATE_RANGE` | `endDate < startDate` hoặc ngày nằm ngoài `(planYear, planMonth)` |
| `400` | `FUTURE_ACTUAL_NOT_ALLOWED` | `NVKH` cố nhập sản lượng thực tế cho ngày tương lai (`plan_date > todayVN`) |
| `400` | `INVALID_TRANSFER_QUANTITY` | Số lượng chuyển xưởng $\le 0$ hoặc vượt quá phần chưa sản xuất |
| `400` | `SAME_WORKSHOP_TRANSFER` | Xưởng đích trùng với xưởng nguồn |
| `400` | `TARGET_USER_NOT_NVKH` | Cố gán xưởng trong `user_workshops` cho tài khoản không phải role `NVKH` |
| `400` | `IMPORT_VALIDATION_FAILED` | File Excel Import có ít nhất 1 dòng lỗi khi `dryRun = false` |
| `403` | `WORKSHOP_ACCESS_DENIED` | `NVKH` cố truy cập/nhập thực tế/xem lịch sử/xuất Excel của xưởng không được phân công |
| `404` | `PRODUCTION_PLAN_NOT_FOUND` | Không tìm thấy dòng KHSX theo UUID |
| `409` | `DUPLICATE_PRODUCTION_PLAN` | Trùng khóa `(productId, workshopId, planYear, planMonth)` |
| `409` | `PLAN_HAS_ACTUAL_PRODUCTION` | `SA`/`TPKH` gọi xóa dòng kế hoạch đã có `actual_quantity > 0` mà chưa truyền `?force=true` |
| `409` | `STALE_PLAN_VERSION` | `rowVersion` client gửi lên đã cũ vì có người khác vừa sửa dòng kế hoạch này |
