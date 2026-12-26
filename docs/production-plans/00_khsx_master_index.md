# 00 — Bộ Tài Liệu Đặc Tả Chuẩn: Phân Hệ Kế Hoạch Sản Xuất (`erp-be` + `FE-TAMI`)

> **Trạng thái:** Bản Đặc Tả Chuẩn v1.0 (Đã cập nhật toàn bộ 6 quyết định nghiệp vụ đã chốt — Sẵn sàng rà soát lần cuối trước khi lập kế hoạch triển khai)  
> **Phạm vi hệ thống:** Backend [`E:\TaMi\erp-be`](../..) (NestJS 11 + TypeORM + PostgreSQL 15) & Frontend [`E:\TaMi\FE-TAMI`](../../../FE-TAMI) (React 19 + TypeScript + TanStack Query v5 + Zustand + Tailwind v4 TailAdmin)

---

## 1. Chỉ Mục Bộ Tài Liệu Đặc Tả (Single Source of Truth)

Bộ tài liệu được tách thành **5 tài liệu chuyên sâu độc lập** (cùng tài liệu tổng quan này) để đội ngũ kỹ thuật và nghiệp vụ dễ dàng rà soát, góp ý từng phần và làm căn cứ duy nhất khi lập kế hoạch triển khai & kiểm thử:

| # | Tài liệu | Nội dung chính |
| :-: | :--- | :--- |
| **01** | **[01 — Đặc Tả Nghiệp Vụ, Công Thức Tính Toán & Dynamic Engine](./01_khsx_business_rules_and_formulas.md)** | Vòng đời PO $\to$ KHSX (lưu ý đặc thù `PoStatus.DRAFT` vs `ProductStatus.DRAFT`), tách 5 đại lượng sản lượng (case mẫu 2 màu × 3 size = 900 sp), **quy tắc đánh giá Xanh ($\ge 100\%$) / Vàng ($85\text{–}99.9\%$) / Đỏ ($< 85\%$) ở 4 cấp độ**, công thức **dự báo khả năng hoàn thành mục tiêu ban đầu**, 3 cơ chế phân bổ, Dynamic Engine, Spillover, Forecast 4 chế độ, Chuyển xưởng, Chính sách xóa 2 lớp có cảnh báo, xử lý 11 lỗi hệ thống cũ. |
| **02** | **[02 — Đặc Tả Cơ Sở Dữ Liệu, Migration & Phân Quyền Dữ Liệu (RBAC + Workshop Scoping)](./02_khsx_database_and_rbac_spec.md)** | ERD chi tiết, củng cố bảng `production_plans` & `production_plan_days`, thiết kế bảng mới **`user_workshops` (N–N cho NVKH quản lý 5/15 xưởng)**, 2 Migration SQL chuẩn PostgreSQL, ma trận quyền `SA`/`TPKH`/`NVKH`/`DIRECTOR`/`ACCOUNTING`/`RD`/`IT`, cơ chế **Workshop Scoping Zero-Leakage trên 6 bề mặt**, tích hợp Audit Log (`entity-audit.config.ts`, `http-audit-classifier.ts`). |
| **03** | **[03 — Đặc Tả Hợp Đồng API (REST), Realtime SSE & Nhập/Xuất Excel](./03_khsx_api_and_realtime_spec.md)** | Toàn bộ **21 endpoints** (Scope, Lookups, Phân công xưởng NVKH, CRUD, Batch đa tháng, Actuals, Delete 2 lớp `?force=true`, Recalculate, Forecast A/B, Redistribute + Spillover, Transfer Workshop, SSE có filter theo xưởng NVKH, Import/Export Excel thật `exceljs`), JSON request/response chuẩn, mở rộng Dashboard API, và bảng **15 mã lỗi nghiệp vụ** khớp `HttpExceptionFilter` & `apiError.ts`. |
| **04** | **[04 — Đặc Tả Giao Diện, Màn Hình, Luồng Tương Tác & Kiến Trúc Frontend (`FE-TAMI`)](./04_khsx_frontend_ux_spec.md)** | Cấu trúc thư mục chuẩn `FE-TAMI` (TanStack Query + Zustand + Zod), ma trận ẩn/hiện UI theo role, đặc tả chi tiết **9 màn hình & modal** (Bảng Timeline Xanh/Vàng/Đỏ + Khả năng hoàn thành, Modal Lập/Sửa Fullscreen + Drag-to-Fill + Undo, Dynamic Adjust, Máy tính A/B `Ctrl+M`, Chuyển xưởng, Modal Xóa 2 lớp mất dữ liệu xưởng, Modal Phân công xưởng NVKH, TV Xưởng Fullscreen, Import/Export Excel), SSE cache sync và bảng màu Light/Dark Mode TailAdmin. |
| **05** | **[05 — Ma Trận Kiểm Thử (QA/UAT), Rủi Ro Kỹ Thuật & Định Hướng Mở Rộng](./05_khsx_qa_risks_and_readiness.md)** | 24 kịch bản kiểm thử trọng yếu (`SEC-01..10`, `BIZ-01..07`, `ENG-01..07`), 6 rủi ro kỹ thuật & biện pháp phòng ngừa, danh sách chính xác các file tích hợp liên phân hệ, tiêu chí nghiệm thu (DoD), và định hướng mở rộng giai đoạn 2 (Workbook T1, ngày lễ, notifications). |

---

## 2. Bảng Tổng Hợp 6 Quyết Định Nghiệp Vụ Đã Chốt

| # | Chủ đề | Quyết định đã chốt áp dụng xuyên suốt bộ tài liệu |
| :-: | :--- | :--- |
| **1** | **Quyền Tạo / Sửa / Xóa / Điều phối KHSX** | Cho phép **`TPKH` và `SA`** toàn quyền (tạo, sửa, xóa, điều chỉnh động, chuyển xưởng, import/export, phân công xưởng cho NVKH). |
| **2** | **Phạm vi & Quyền của `NVKH`** | **Phân công nhiều xưởng theo mô hình N–N (`user_workshops`)**: VD 1 `NVKH` quản lý `5/15` xưởng thì **chỉ xem, xuất Excel, xem TV Xưởng, nhận SSE và nhập sản lượng thực tế (`actual_quantity`) cho đúng 5 xưởng được gán**; tuyệt đối không thấy dữ liệu của 10 xưởng còn lại. `TPKH` và `SA` toàn quyền quản lý bảng phân công này. |
| **3** | **Trạng thái PO được phép lên KHSX** | PO trạng thái **Nháp (`PurchaseOrder.status = 'draft'`) chưa được lên kế hoạch** (và chặn PO/SP đã hủy hoặc lưu trữ). Mọi PO ở các trạng thái xử lý còn lại (`pending_rd`, `in_progress`, `closed`) đều được lên kế hoạch (lưu ý: `PurchaseOrderProduct.status = 'draft'` trong `erp-be` đại diện cho "Đang xử lý" nên **được phép chọn**). |
| **4** | **Phạm vi tính năng đợt 1** | Triển khai trọn vẹn **bộ chức năng Kế hoạch Sản xuất chuẩn như hệ thống cũ** (đã sửa hết 11 lỗi cũ + nâng cấp nền tảng `erp-be`/`FE-TAMI` + bổ sung phân công xưởng NVKH & đánh giá Xanh/Vàng/Đỏ 4 cấp); để phần trường đặc thù Workbook T1 (`fabric_arrival_date`, `fabric_code`, `custom_fields B/I/L/N`) mở rộng ở giai đoạn sau. |
| **5** | **Chính sách xóa dòng đã có sản lượng thực tế** | **Chỉ `SA` và `TPKH` được xóa**. Nếu dòng đã có `actual_quantity > 0`, áp dụng cơ chế **2 lớp bảo vệ** (BE trả `409 PLAN_HAS_ACTUAL_PRODUCTION` kèm số liệu khi chưa có `?force=true`; FE hiện Modal cảnh báo đỏ nêu rõ sẽ mất toàn bộ dữ liệu lịch sử sản xuất xưởng và yêu cầu người dùng xác nhận đồng ý trước khi xóa + BE chụp full snapshot vào Audit Log). |
| **6** | **Sản lượng đơn hàng, mục tiêu tự do & Hệ thống màu Xanh/Vàng/Đỏ + Dự báo hoàn thành** | - `orderQuantity` = tổng tất cả `màu × size` của sản phẩm PO (VD: Xanh 100/100/100 + Đỏ 200/200/200 = `900`).<br>- Cho phép 1 PO chia chạy nhiều tháng, nhiều xưởng.<br>- `plannedQuantity` là số tự do TPKH nhập, không ép tổng ngày phải bằng đúng `plannedQuantity`.<br>- Chuẩn hóa thang màu **Xanh ($\ge 100\%$ đạt/vượt plan) · Vàng ($85\text{–}99.9\%$ sấp xỉ plan) · Đỏ ($< 85\%$ so với plan)** theo **4 cấp độ**: từng ngày, theo sản phẩm/dòng kế hoạch, theo tổng mã PO đa xưởng/đa tháng, và **dự báo khả năng hoàn thành mục tiêu ban đầu** dựa trên sản lượng & tốc độ thực tế hiện tại. |

---

## 3. Kiến Trúc Tổng Thể End-to-End

```mermaid
flowchart TB
    subgraph FE["FE-TAMI (React 19 · TanStack Query v5 · Zustand v5 · TailAdmin Light/Dark)"]
        SIDE["AppSidebar + ProductionPlanRoute"]
        PAGE["ProductionPlansPage (/plans)"]
        STORE["productionPlanUiStore (Zustand)"]
        RQ["useProductionPlans & useWorkshopAssignments"]
        SSEFE["useProductionPlanEvents (Fetch Stream + Bearer + scope:updated)"]
        UI["9 Màn hình / Modal:\nTimeline Xanh-Vàng-Đỏ · CreateEdit Fullscreen · DynamicAdjust\nCalculator A/B · Transfer · Delete 2 lớp · Phân công NVKH\nTV Xưởng · Import/Export Excel"]
        HIST["EntityHistoryDrawer"]
        DASHFE["DashboardSummaryView"]
    end

    PROXY["Vite / Reverse Proxy (/api/* -> /*)"]

    subgraph BE["erp-be (NestJS 11 · TypeORM · PostgreSQL 15)"]
        GUARD["JwtAuthGuard + PermissionGuard"]
        POLICY["ProductionPlansPolicy\n(RBAC + WorkshopAccessScope từ user_workshops)"]
        CTRL["ProductionPlansController (21 Endpoints)"]
        SVC["ProductionPlansService & AssignmentsService"]
        ENG["DynamicTargetEngineService\n(Xanh/Vàng/Đỏ 4 cấp + Feasibility + Spillover + Forecast)"]
        TRANS["ProductionPlanTransferService"]
        XLS["ProductionPlanExcelService (exceljs)"]
        SSEBE["ProductionPlansSseService\n(Workshop-Filtered Fan-out + Heartbeat 30s)"]
        AUDIT["AuditService (Entity + Scoped History)"]
        DASHBE["ManagementDashboardService"]
        DB[("PostgreSQL 15\nproduction_plans\nproduction_plan_days\nuser_workshops (NEW)\npurchase_order_products\nworkshops · users")]
    end

    SIDE --> PAGE
    PAGE --> STORE & RQ & SSEFE & UI & HIST
    UI --> RQ
    RQ -- "Axios + Bearer JWT" --> PROXY --> GUARD --> CTRL
    SSEFE -- "Fetch Stream + Bearer JWT" --> PROXY
    CTRL --> POLICY --> SVC & ENG & TRANS & XLS & SSEBE
    SVC & ENG & TRANS --> DB
    SVC & TRANS --> AUDIT
    SVC & ENG & TRANS --> SSEBE
    SSEBE -. "plans:* / scope:updated\n(đã lọc theo xưởng NVKH)" .-> SSEFE
    SSEFE -. "invalidateQueries" .-> RQ
    DASHBE --> DB
    DASHBE --> DASHFE
```

---

## 4. Khung Lộ Trình 5 Giai Đoạn (Tham Chiếu Khi Lên Kế Hoạch Triển Khai)

Sau khi bạn rà soát và chốt xong bộ 6 tài liệu đặc tả này, kế hoạch triển khai chi tiết sẽ được bóc tách theo 5 giai đoạn tuần tự an toàn:

1. **Giai đoạn 1 — DB, Migration, Phân quyền & CRUD Cốt Lõi (`erp-be`)**: Migrations (`user_workshops`, hardening `production_plans`, 5 permissions), `ProductionPlansPolicy` (Workshop Scoping NVKH), CRUD + Batch + Actuals + Delete 2 lớp + Phân công xưởng NVKH + Audit integration + Unit tests.
2. **Giai đoạn 2 — Công Thức Tiến Độ 4 Cấp, Dynamic Engine, Chuyển Xưởng & SSE (`erp-be`)**: Thang Xanh/Vàng/Đỏ + `completionFeasibility`, `recalculate`, `forecast` A/B, `redistribute` + `Spillover`, `transfer-workshop`, SSE có lọc xưởng NVKH, mở rộng `ManagementDashboardService`.
3. **Giai đoạn 3 — Giao Diện Cốt Lõi & Phân Công Xưởng (`FE-TAMI`)**: Types/API/Hooks/Store/Route/Sidebar, Bảng Timeline Xanh/Vàng/Đỏ + cột Khả năng hoàn thành + nhập nhanh thực tế cho NVKH/TPKH, Modal Lập/Sửa Fullscreen (`+ Tháng tiếp theo`, 3 cơ chế rải, Drag-to-Fill, Undo), Modal Xóa 2 lớp, Modal Phân công xưởng NVKH.
4. **Giai đoạn 4 — Điều Phối Nâng Cao, TV Xưởng & Tích Hợp (`FE-TAMI`)**: `DynamicAdjustPanel` (+ `monthlyWarning`), `PlanCalculatorDrawer` (`Ctrl+M` A/B), `TransferWorkshopModal`, `WorkshopDisplayOverlay` realtime qua SSE, `EntityHistoryButton`, block tiến độ trên Dashboard.
5. **Giai đoạn 5 — Excel Thật (`exceljs`) & Kiểm Thử Tổng Thể (`erp-be` + `FE-TAMI`)**: Export 3 định dạng có tô màu Xanh/Vàng/Đỏ, Import 2 bước (`dryRun` preview lỗi từng dòng), kiểm thử trọn bộ 24 test cases QA/UAT/Security.
