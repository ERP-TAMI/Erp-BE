# 05 — Ma Trận Kiểm Thử (QA/UAT), Rủi Ro Kỹ Thuật & Định Hướng Mở Rộng

> **Thuộc bộ tài liệu:** Đặc tả Chuẩn Phân hệ Kế Hoạch Sản Xuất (`erp-be` + `FE-TAMI`)  
> **Chỉ mục tổng:** [00_khsx_master_index.md](./00_khsx_master_index.md)  
> **Tài liệu liên quan:** [01 — Nghiệp vụ & Công thức](./01_khsx_business_rules_and_formulas.md) · [02 — Database & RBAC](./02_khsx_database_and_rbac_spec.md) · [03 — API & Realtime](./03_khsx_api_and_realtime_spec.md) · [04 — Frontend UX](./04_khsx_frontend_ux_spec.md)

---

## 1. Ma Trận Kiểm Thử Trọng Yếu (QA / Unit / Security / UAT)

### 1.1. Nhóm Test Bảo Mật & Phân Quyền Xưởng (`NVKH` 5/15 Xưởng)

| ID | Kịch bản kiểm thử | Kết quả kỳ vọng | Mức độ |
| :--- | :--- | :--- | :-: |
| **SEC-01** | `NVKH` được gán 5 xưởng (`W1..W5`) trong tổng 15 xưởng gọi `GET /production-plans` không truyền `workshopId` | Chỉ trả kế hoạch thuộc `W1..W5`; `summary` KPI chỉ tính trên `W1..W5`; không lộ dữ liệu `W6..W15`. | P0 |
| **SEC-02** | `NVKH` cố truyền `?workshopId=W6` vào `GET /production-plans`, `GET /production-plans/export`, hoặc gọi `GET /production-plans/:planIdCuaW6` | Từ chối `403 Forbidden` (`WORKSHOP_ACCESS_DENIED`). | P0 |
| **SEC-03** | `NVKH` cố gọi `PATCH /production-plans/:planIdCuaW6/actuals` | Từ chối `403 Forbidden` (`WORKSHOP_ACCESS_DENIED`), DB không đổi. | P0 |
| **SEC-04** | `NVKH` gọi `PATCH /production-plans/:planIdCuaW1/actuals` với `planDate = todayVN + 1` (ngày tương lai) | Từ chối `400 Bad Request` (`FUTURE_ACTUAL_NOT_ALLOWED`). | P0 |
| **SEC-05** | `NVKH` cố gọi `POST /production-plans`, `PATCH /:id`, `DELETE /:id`, `POST /:id/redistribute`, `POST /:id/transfer-workshop`, `PUT /workshop-assignments/:id` | Tất cả từ chối `403 Forbidden`. | P0 |
| **SEC-06** | `NVKH` đang mở kết nối SSE (`W1..W5`); `TPKH` cập nhật sản lượng ở `W10` | Client SSE của `NVKH` **KHÔNG nhận** bất kỳ frame nào của `W10`. | P0 |
| **SEC-07** | `TPKH` thu hồi `W5` khỏi `NVKH` trong khi `NVKH` vẫn đang đăng nhập (JWT chưa hết hạn) | Ngay lập tức: `NVKH` nhận SSE `scope:updated`, gọi lại `GET /production-plans` mất ngay `W5`; gọi `PATCH` lên `W5` trả `403` ngay tức thì (0 giây trễ). | P0 |
| **SEC-08** | `NVKH` chưa được gán xưởng nào (`user_workshops` rỗng) truy cập `/plans` | API trả `200 OK` với `items: []`, `hasAssignedWorkshops: false`; FE hiển thị Empty State lịch sự, không lỗi SQL `IN ()`. | P0 |
| **SEC-09** | `NVKH` cố gọi `GET /audit/history?aggregateType=ProductionPlan&aggregateId=<planIdCuaW6>` | Từ chối `403 Forbidden`. | P0 |
| **SEC-10** | `SA` và `TPKH` thực hiện toàn bộ thao tác xem/tạo/sửa/xóa/nhập thực tế/phân công xưởng trên cả 15 xưởng | Thành công `200`/`201` trên mọi xưởng; `IT` nhận `403` và không thấy menu KHSX. | P0 |

### 1.2. Nhóm Test Nghiệp Vụ PO, Công Thức Sản Lượng & Thang Màu Xanh / Vàng / Đỏ

| ID | Kịch bản kiểm thử | Kết quả kỳ vọng | Mức độ |
| :--- | :--- | :--- | :-: |
| **BIZ-01** | PO trạng thái `draft` (Nháp) có sản phẩm `A01` | Không xuất hiện trong `GET /production-plans/po-products`; gọi `POST /production-plans` trực tiếp trả `400 PO_DRAFT_NOT_ELIGIBLE`. | P0 |
| **BIZ-02** | PO trạng thái `pending_rd` hoặc `in_progress` hoặc `closed` có sản phẩm `A01` ở trạng thái `ProductStatus.DRAFT` (tức "Đang xử lý") | Xuất hiện hợp lệ trong `/po-products` và tạo kế hoạch thành công! *(Xác minh không mắc bẫy lọc nhầm `product.status != 'draft'`)* | P0 |
| **BIZ-03** | Mã `A01` có 2 màu × 3 size (Xanh 100/100/100 + Đỏ 200/200/200), chia 3 dòng: Xưởng A T4 (`400`), Xưởng A T5 (`200`), Xưởng B T4 (`300`) | `orderQuantity = 900`, `totalAllocatedAcrossPlans = 900`, `unallocatedOrderQuantity = 0`; KPI tháng 4 có `totalUniqueOrderQuantity = 900` (không cộng trùng thành 1800) và `totalPlannedQuantity = 700`. | P0 |
| **BIZ-04** | TPKH nhập `plannedQuantity = 400`, nhưng chỉ rải các ngày tổng `350` (hoặc `420`) | Lưu thành công không chặn lỗi; trả rõ `scheduledQuantity = 350`, `scheduleVariance = -50`. | P0 |
| **BIZ-05** | Kiểm thử biên màu Xanh / Vàng / Đỏ (`dayHealth`, `paceHealth`, `completionHealth`): `105%`, `100%`, `99.9%`, `85.0%`, `84.9%`, `0%` | `105%` $\to$ `green`; `100%` $\to$ `green`; `99.9%` $\to$ `yellow`; `85.0%` $\to$ `yellow`; `84.9%` $\to$ `red`; ngày quá khứ `actual=0, planned>0` $\to$ `red`; ngày hôm nay `actual=0` $\to$ `in_progress` (không đỏ oan). | P0 |
| **BIZ-06** | Khả năng hoàn thành mục tiêu ban đầu (`feasibility`): `planned=400`, `actual=180` (6 ngày $\to$ TB 30/ngày), còn 6 ngày làm việc (`workshop.dailyCapacity=50`) | `projectedTotal = 360`, `projectedCompletionRate = 90%`, `status = 'at_risk'` (Vàng), `requiredDailyRate = 37`, `projectedFinishDate` cộng đúng 8 ngày làm việc (bỏ CN). | P0 |
| **BIZ-07** | Khả năng hoàn thành (`off_track`): `projectedCompletionRate = 75%` (`< 85%`) HOẶC `requiredDailyRate = 65 > workshop.dailyCapacity = 50` | `status = 'off_track'` (Đỏ) kèm thông điệp cảnh báo rõ ràng. | P0 |

### 1.3. Nhóm Test Xóa 2 Lớp, Dynamic Engine, Chuyển Xưởng & Concurrency

| ID | Kịch bản kiểm thử | Kết quả kỳ vọng | Mức độ |
| :--- | :--- | :--- | :-: |
| **ENG-01** | `TPKH`/`SA` gọi `DELETE /production-plans/:id` (chưa có `?force=true`) trên dòng đã có `totalActualQuantity = 320` | Trả `409 PLAN_HAS_ACTUAL_PRODUCTION` kèm `details` (`totalActualQuantity: 320`, `daysWithActualCount`, `workshopName`); DB chưa xóa. | P0 |
| **ENG-02** | `TPKH`/`SA` xác nhận modal cảnh báo đỏ và gọi `DELETE /production-plans/:id?force=true` | Ghi full snapshot (kèm mảng `actual_quantity` các ngày) vào `audit_events` với `reason` không rỗng $\to$ xóa thành công $\to$ phát SSE `plans:deleted`. | P0 |
| **ENG-03** | `recalculate` và `redistribute` khi có 2 ngày tương lai đã khóa tay (`is_manual_override = true`) | Giữ nguyên 100% giá trị 2 ngày khóa tay; chỉ rải phần còn lại vào ngày mở khóa & bỏ Chủ nhật. | P0 |
| **ENG-04** | `redistribute` tháng 12/2026 tràn sang tháng 01/2027 (`allowSpillover = true`) và trường hợp `allowSpillover = false` | Khi `true`: tự tạo/cập nhật dòng `01/2027` trong cùng transaction; khi `false`: trả `monthlyWarning` nêu chính xác sản lượng dư. | P1 |
| **ENG-05** | `transfer-workshop` chuyển `220` sp từ Xưởng A sang Xưởng B (khi Xưởng B chưa có dòng và khi Xưởng B đã có dòng cùng tháng) | Xưởng A giảm `plannedQuantity` và giữ nguyên `actual_quantity` lịch sử; Xưởng B tạo mới hoặc cộng dồn **và rải sẵn `days`** ngay trong 1 transaction. | P0 |
| **ENG-06** | Optimistic Locking: Tab 1 và Tab 2 cùng mở `plan` có `rowVersion = 4`; Tab 1 lưu thành công (`rowVersion -> 5`); Tab 2 lưu với `rowVersion = 4` | Tab 2 nhận `409 STALE_PLAN_VERSION`; FE báo rõ có người vừa chỉnh sửa và tự tải lại bản mới nhất. | P1 |
| **ENG-07** | Import Excel `.xlsx`: file có 2 dòng lỗi (1 dòng PO Nháp, 1 dòng ngày 31 tháng 4) khi `dryRun=true` và `dryRun=false` | `dryRun=true` trả đủ danh sách 2 lỗi theo đúng số dòng/cột Excel; `dryRun=false` từ chối `400 IMPORT_VALIDATION_FAILED`, rollback sạch không ghi dòng nào. | P1 |

---

## 2. Phân Tích Rủi Ro Kỹ Thuật & Biện Pháp Giảm Thiểu

| # | Rủi ro kỹ thuật | Tác động | Biện pháp kiểm soát trong thiết kế |
| :-: | :--- | :--- | :--- |
| **R1** | **Lệch múi giờ `DATE` giữa PostgreSQL / NodeJS / Browser** (gây lệch 1 ngày hoặc sai Chủ nhật) | Sai ngày chấm sản lượng, sai màu Xanh/Vàng/Đỏ, sai dự báo | Dùng cột `DATE` thuần + truyền chuỗi ISO `YYYY-MM-DD`; mọi phép lấy `todayVN` dùng chuẩn `Asia/Ho_Chi_Minh` (`Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })` ở Node/FE và `AT TIME ZONE 'Asia/Ho_Chi_Minh'` ở SQL). |
| **R2** | **Rò rỉ dữ liệu cross-workshop cho `NVKH`** qua endpoint phụ (SSE, Export, Audit History, Dashboard) | Lộ sản lượng của 10 xưởng còn lại ngoài 5 xưởng phụ trách | Mọi truy vấn đi qua 1 resolver duy nhất `ProductionPlansPolicy.resolveWorkshopScope(user)` đọc trực tiếp bảng `user_workshops` (không cache trong JWT); kiểm thử tự động đủ 6 bề mặt (`SEC-01` đến `SEC-09`). |
| **R3** | **Khung bảng Timeline lag khi xem chế độ 3 tháng (~92 cột) hoặc 12 tháng (~365 cột) với 100+ dòng** | Đơ trình duyệt, khó chấm sản lượng nhanh | Dùng `React.memo` cho `PlanDayCell` / `PlanProductRow`, lưu `days` dạng `Record<string, PlanDay>` để tra $O(1)$ thay vì `.find()`, áp dụng row virtualization (`@tanstack/react-virtual`) khi tổng dòng $> 40$, và ở chế độ `12m` mặc định cuộn tới tháng hiện tại kèm tùy chọn thu gọn theo tháng. |
| **R4** | **Kết nối SSE bị proxy ngắt hoặc nghẽn kết nối trên HTTP/1.1** | TV Xưởng đứng hình không cập nhật | Gửi comment `: heartbeat` mỗi `30s`, set `X-Accel-Buffering: no`, giới hạn 1 kết nối SSE/tab (đóng sạch khi rời `/plans`), reconnect exponential backoff + tự refetch TanStack Query sau khi reconnect. |
| **R5** | **Ảnh hưởng ngược sang các test / module đang chạy ổn định của `erp-be`** | Fail CI (`entities.metadata.spec.ts` kiểm cứng `62` entities, `GET /workshops` cho PO/BOM) | Cập nhật chủ động `entities.metadata.spec.ts` (`62 -> 63` khi thêm `UserWorkshop`); giữ nguyên `GET /workshops` cũ và tạo riêng `GET /production-plans/workshops`; chạy đủ `npm run build && npm run lint && npm test` sau mỗi phase. |
| **R6** | **Constraint `ck_audit_reason` trên `audit_events`** | Lỗi 500 DB khi ghi Audit cho `updated`/`deleted` mà thiếu `reason` | Mọi thao tác gọi `AuditService` trong `ProductionPlansService` luôn truyền fallback `reason` tiếng Việt rõ ràng, có unit test kiểm chứng không bao giờ rỗng. |

---

## 3. Checklist Tích Hợp Liên Phân Hệ (Cross-Module Touchpoints)

Trước khi bắt đầu lập kế hoạch code, đây là danh sách **chính xác mọi file sẵn có** trong 2 repo cần chạm vào (để giữ phạm vi tác động gọn gàng, kiểm soát được):

### Trên `E:\TaMi\erp-be`
1. **Migrations mới** (`src/database/migrations/`):
   - Migration củng cố `production_plans` (`workshop_id NOT NULL`, `updated_by`, `row_version`, indexes) + tạo bảng `user_workshops`.
   - Migration seed 5 permissions `production_plans.*` & gán cho `SA`, `TPKH`, `NVKH`, `DIRECTOR`, `ACCOUNTING`, `RD`.
2. **Entities & Metadata**:
   - Cập nhật [`ProductionPlan.entity.ts`](../../src/features/production/entities/ProductionPlan.entity.ts) (`workshopId` non-null, `updatedBy`, `rowVersion`).
   - Thêm `UserWorkshop.entity.ts` vào [`src/features/production/entities/index.ts`](../../src/features/production/entities/index.ts).
   - Cập nhật [`src/database/entities.metadata.spec.ts`](../../src/database/entities.metadata.spec.ts) (`62 -> 63`).
3. **Error Codes**:
   - Bổ sung các mã lỗi KHSX vào [`src/common/enums/error-code.enum.ts`](../../src/common/enums/error-code.enum.ts).
4. **Feature Module (`src/features/production/`)**:
   - Triển khai các controller, service, policy, engine, transfer, excel, sse, DTOs, unit tests trong `src/features/production/`.
5. **Audit Integration (`src/features/audit/`)**:
   - Cập nhật [`entity-audit.config.ts`](../../src/features/audit/entity-audit.config.ts), [`http-audit-classifier.ts`](../../src/features/audit/http-audit-classifier.ts), và bổ sung kiểm tra `WorkshopAccessScope` trong `audit.service.ts` cho `ProductionPlan`.
6. **Dashboard Integration (`src/features/management-dashboard/`)**:
   - Mở rộng [`management-dashboard.service.ts`](../../src/features/management-dashboard/management-dashboard.service.ts) & DTO để bổ sung `productionProgress` (có scoping cho `NVKH` trên Business Dashboard).

### Trên `E:\TaMi\FE-TAMI`
1. **Error Mapping**: Bổ sung fallback tiếng Việt cho mã lỗi KHSX tại [`src/lib/apiError.ts`](../../../FE-TAMI/src/lib/apiError.ts).
2. **Access & Routing**:
   - Thêm `src/lib/productionPlanAccess.ts` và `src/routes/ProductionPlanRoute.tsx`.
   - Gắn route `/plans` vào [`src/App.tsx`](../../../FE-TAMI/src/App.tsx) và menu `Kế hoạch sản xuất` vào [`src/layout/AppSidebar.tsx`](../../../FE-TAMI/src/layout/AppSidebar.tsx).
3. **Module KHSX mới**: `src/types/productionPlan.ts`, `src/api/productionPlan.*`, `src/hooks/useProductionPlans.ts`, `src/hooks/useProductionPlanEvents.ts`, `src/hooks/useWorkshopAssignments.ts`, `src/store/productionPlanUiStore.ts`, `src/lib/productionPlanCalc.ts`, `src/pages/production-plans/`, `src/components/features/production-plans/`.
4. **Dashboard Summary**: Thêm block hiển thị tiến độ sản xuất (`productionProgress`) trong [`DashboardSummaryView.tsx`](../../../FE-TAMI/src/components/features/dashboard/DashboardSummaryView.tsx).

---

## 4. Định Hướng Mở Rộng Giai Đoạn Sau (Ngoài Phạm Vi Đợt 1)

Ghi nhận sẵn để kiến trúc đợt 1 **không tạo nợ kỹ thuật** khi mở rộng về sau:
1. **Mở rộng theo Workbook T1** *(theo bản nháp [`erp-be/specs/2026-12-02/production-plans-api.md`](../../specs/2026-12-02/production-plans-api.md))*: bổ sung các cột tùy chọn `fabric_arrival_date`, `fabric_code`, `custom_fields jsonb` (cột `B/I/L/N`) và đồng bộ danh mục 12 xưởng thực tế (`AS1..AS7, AS.3B, BC, ĐM, Đ Trung, D Châu`) qua 1 migration additive độc lập, không phá vỡ bất kỳ contract API nào của đợt 1.
2. **Lịch ngày lễ Tết Việt Nam (`holidays`)**: hiện mặc định ngày nghỉ là Chủ nhật; có thể thêm bảng `company_holidays(holiday_date DATE PRIMARY KEY, name)` và cắm thẳng vào hàm `isWorkingDay(date)` của `DynamicTargetEngineService` mà không đổi cấu trúc `production_plan_days`.
3. **Thông báo In-App tự động (`notifications` module sẵn có trong `erp-be`)**: bắn thông báo chuông cho `TPKH` khi một dòng kế hoạch chuyển sang trạng thái Đỏ (`off_track`) hoặc khi `NVKH` vừa được gán/thu hồi xưởng phụ trách.

---

## 5. Tiêu Chí Nghiệm Thu Chuẩn (Definition of Done)

Phân hệ chỉ được coi là hoàn tất khi đạt **100% 6 tiêu chí**:
1. **Backend build & test xanh**: `npm run build`, `npm run lint`, `npm test` pass toàn bộ (gồm `entities.metadata.spec.ts` = 63 entities và bộ unit test mới cho Policy, Service, Engine, Transfer, Excel, SSE).
2. **Frontend build & test xanh**: `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` pass không lỗi, không warning kiểu `any` lỏng lẻo.
3. **Pass 100% nhóm Security/Scoping (`SEC-01` → `SEC-10`)**: xác minh thực tế tài khoản `NVKH` quản lý 5/15 xưởng không thể thấy hay thao tác bất kỳ dữ liệu nào của 10 xưởng còn lại qua UI, REST, SSE, Export hay Audit History.
4. **Pass 100% công thức tiến độ & màu Xanh/Vàng/Đỏ (`BIZ-01` → `BIZ-07`)**: khớp số liệu trên case mẫu 2 màu × 3 size = 900 sp chia đa xưởng/đa tháng.
5. **Pass quy trình xóa 2 lớp có cảnh báo mất lịch sử sản xuất xưởng (`ENG-01`, `ENG-02`)** và xác minh vết Audit đầy đủ trong `EntityHistoryDrawer`.
6. **Hiển thị chuẩn cả Light Mode & Dark Mode** và đồng bộ tức thì giữa 2 tab trình duyệt (máy NVKH chấm thực tế $\to$ màn hình TV Xưởng và màn hình TPKH tự cập nhật ngay qua SSE).
