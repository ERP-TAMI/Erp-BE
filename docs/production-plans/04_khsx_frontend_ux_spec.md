# 04 — Đặc Tả Giao Diện, Màn Hình, Luồng Tương Tác & Kiến Trúc Frontend (`FE-TAMI`)

> **Thuộc bộ tài liệu:** Đặc tả Chuẩn Phân hệ Kế Hoạch Sản Xuất (`erp-be` + `FE-TAMI`)  
> **Chỉ mục tổng:** [00_khsx_master_index.md](./00_khsx_master_index.md)  
> **Tài liệu liên quan:** [01 — Nghiệp vụ & Công thức](./01_khsx_business_rules_and_formulas.md) · [02 — Database & RBAC](./02_khsx_database_and_rbac_spec.md) · [03 — API & Realtime](./03_khsx_api_and_realtime_spec.md)

---

## 1. Kiến Trúc Phân Lớp Trong `FE-TAMI`

Tuyệt đối **không mang `PlanContext` kiểu cũ** từ `FE-Demo-First` sang. Toàn bộ phân hệ bám chặt kiến trúc chuẩn của [`FE-TAMI`](../../../FE-TAMI): **Server State bằng TanStack Query v5**, **UI/Filter State bằng Zustand v5**, **Validation bằng Zod**, **Style bằng Tailwind CSS v4 (TailAdmin tokens, hỗ trợ đầy đủ Light & Dark Mode)**.

```text
src/
├── types/
│   └── productionPlan.ts                 # Full TS types khớp 100% hợp đồng Tài liệu 03
├── api/
│   ├── productionPlan.keys.ts            # Query key factory (scope, workshops, list, detail, poProducts, assignments)
│   ├── productionPlan.schema.ts          # Zod schema cho Create/Edit/Batch/Transfer/Redistribute/Assignments
│   └── productionPlan.api.ts             # Axios wrapper qua apiClient + export blob + import FormData
├── hooks/
│   ├── useProductionPlans.ts             # Queries + Mutations (tự invalidate & xử lý 409/403)
│   ├── useProductionPlanEvents.ts        # Fetch-based SSE client (Bearer JWT + auto-refresh + backoff + scope:updated)
│   └── useWorkshopAssignments.ts         # Query/Mutation cho màn hình phân công xưởng NVKH
├── store/
│   └── productionPlanUiStore.ts          # Zustand store: viewMode, year, month, workshopId, search, healthFilter, feasibilityFilter, selectedPlanId, activeModal, tvMode
├── lib/
│   ├── productionPlanAccess.ts           # Helper kiểm tra quyền UI (canViewPlans, canManagePlans, canUpdateActuals, canManageAssignments, canExportPlans)
│   └── productionPlanCalc.ts             # Pure functions preview (3 chế độ rải ngày, màu Xanh/Vàng/Đỏ, kéo thả 2D, undo stack)
├── routes/
│   └── ProductionPlanRoute.tsx           # Route guard kiểm tra quyền production_plans.view (chặn IT / không đủ quyền)
├── pages/
│   └── production-plans/
│       └── ProductionPlansPage.tsx       # Trang chính /plans
└── components/features/production-plans/
    ├── PlanHeaderBar.tsx                 # Tiêu đề, badge scope NVKH, các nút hành động chính
    ├── PlanKpiCards.tsx                  # 5 thẻ KPI (chống cộng trùng orderQuantity + bộ đếm Xanh/Vàng/Đỏ + Feasibility)
    ├── PlanFilterBar.tsx                 # 1m/3m/12m, chọn tháng/năm, chọn xưởng (scoped), tìm kiếm, lọc màu & khả năng hoàn thành
    ├── PlanTimelineTable.tsx             # Bảng chính (sticky columns + nhóm theo xưởng + dòng tổng tải xưởng + virtualization)
    ├── PlanProductRow.tsx                # 1 dòng sản phẩm (cột tiến độ Xanh/Vàng/Đỏ + cột Khả năng hoàn thành + các ô ngày)
    ├── PlanDayCell.tsx                   # Ô ngày 2 tầng (KH có ổ khóa + TT nhập nhanh + màu Xanh/Vàng/Đỏ + Tooltip)
    ├── PlanFeasibilityBadge.tsx          # Badge & Popover giải thích chi tiết khả năng hoàn thành mục tiêu ban đầu
    ├── CreateEditPlanModal.tsx           # Modal Fullscreen Lập/Sửa kế hoạch (+ Tháng tiếp theo, 3 cơ chế rải, Drag-to-Fill, Ctrl+Z)
    ├── DynamicAdjustPanel.tsx            # Panel Điều chỉnh động, Tràn tháng (Spillover) & banner monthlyWarning
    ├── PlanCalculatorDrawer.tsx          # Drawer Máy tính dự báo 4 chế độ + So sánh kịch bản A/B (Ctrl+M)
    ├── TransferWorkshopModal.tsx         # Modal Chuyển xưởng (toàn phần / chia tải)
    ├── DeletePlanConfirmModal.tsx        # Modal Xóa 2 lớp (Cảnh báo đỏ mất toàn bộ dữ liệu lịch sử sản xuất xưởng)
    ├── WorkshopAssignmentsModal.tsx      # Modal Phân công xưởng cho nhân viên NVKH (TPKH + SA)
    ├── WorkshopDisplayOverlay.tsx        # Chế độ TV Xưởng Fullscreen realtime
    ├── ImportPlansModal.tsx              # Modal Nhập Excel 2 bước (Dry-run preview lỗi từng dòng -> Xác nhận)
    └── ExportPlansModal.tsx              # Modal Xuất Excel thật (single / merged / sheets)
```

---

## 2. Điều Hướng, Định Tuyến & Phân Quyền Giao Diện

### 2.1. Định tuyến & Sidebar
- **Route chính**: `/plans` (nằm trong `AppLayout` cho người dùng vận hành `SA`, `TPKH`, `NVKH`, `RD`, `ACCOUNTING`, và có thể truy cập từ `ManagementLayout` tại `/management/plans` cho `DIRECTOR` ở chế độ chỉ xem, hoặc mở chung route `/plans` cho `DIRECTOR` tùy cấu trúc sidebar hiện tại — lưu ý giữ nhất quán với `areaAccess.ts`).
- **Mục menu trên [`AppSidebar.tsx`](../../../FE-TAMI/src/layout/AppSidebar.tsx)**:
  - Tên mục: **`Kế hoạch sản xuất`**
  - Icon: `CalendarIcon` (sẵn có tại `src/icons/calendar.svg`)
  - Điều kiện hiển thị: `canViewProductionPlans(user)` (`production_plans.view`, tự động ẩn với `IT`).

### 2.2. Khác biệt Giao diện theo Vai trò

| Thành phần UI | `SA` & `TPKH` | `NVKH` (5/15 xưởng) | `DIRECTOR` / `ACCOUNTING` / `RD` |
| :--- | :--- | :--- | :--- |
| Nút **`+ Lập kế hoạch`** | Hiện | **Ẩn** | **Ẩn** |
| Nút **`Phân công xưởng NVKH`** | Hiện | **Ẩn** | **Ẩn** |
| Nút **`Nhập Excel`** | Hiện | **Ẩn** | **Ẩn** |
| Nút **`Xuất Excel`** | Hiện | Hiện *(chỉ xuất xưởng được gán)* | Hiện *(chỉ `DIRECTOR`/`ACCOUNTING`)* |
| Nút **`TV Xưởng`** | Hiện *(mọi xưởng)* | Hiện *(chỉ xưởng được gán)* | Hiện *(mọi xưởng)* |
| Nút **`Máy tính (Ctrl+M)`** | Hiện *(có nút Áp dụng)* | Hiện *(chỉ tính thử, ẩn nút Áp dụng)* | Hiện *(chỉ đọc)* |
| Sửa inline **`KH` (tầng trên ô ngày)** | Được sửa + khóa/mở khóa | Chỉ xem | Chỉ xem |
| Sửa inline **`TT` (tầng dưới ô ngày)** | Được sửa mọi ngày | **Được sửa cho xưởng được gán & `planDate <= todayVN`** | Chỉ xem |
| Menu hành động dòng (`Sửa`, `Điều chỉnh động`, `Chuyển xưởng`, `Xóa`) | Hiện đầy đủ | **Ẩn toàn bộ** *(chỉ còn `Xem chi tiết`, `Máy tính`, `Lịch sử`)* | Chỉ còn `Xem chi tiết`, `Lịch sử` |
| Banner phạm vi xưởng | Không cần (hoặc nhãn *"Toàn bộ X xưởng"*) | **Luôn hiện badge**: *"Phạm vi của bạn: 5 xưởng (AS1, AS2...)"* | Nhãn *"Chế độ chỉ xem"* |

---

## 3. Đặc Tả Chi Tiết 9 Màn Hình & Modal

### Màn hình 1 — Trang Chính Lưới Kế Hoạch Sản Xuất (`/plans`)

#### 3.1.1. Trạng thái đặc biệt cho `NVKH` chưa được phân công xưởng
- Khi `myScope.scopeMode === 'SCOPED' && myScope.assignedWorkshops.length === 0`:
  - Hiển thị Empty State rõ ràng ở giữa màn hình: *"Tài khoản của bạn chưa được phân công phụ trách xưởng sản xuất nào. Vui lòng liên hệ Trưởng phòng Kế hoạch (TPKH) để được cấp quyền theo dõi và chấm sản lượng xưởng."*
  - Ẩn bảng Timeline và nút Xuất Excel để giao diện sạch sẽ, không gây hiểu nhầm hệ thống lỗi.

#### 3.1.2. Dải 5 Thẻ KPI Tổng Hợp (`PlanKpiCards`)
1. **Tổng đơn hàng PO (Unique SP)**: hiển thị `totalUniqueOrderQuantity` kèm chú thích *"Trên X mã sản phẩm (không cộng trùng đa xưởng)"*.
2. **Tổng Kế hoạch tháng / Đã rải**: hiển thị `totalPlannedQuantity` (SL mục tiêu ban đầu) và dòng phụ `Đã rải: totalScheduledQuantity (chênh lệch ±Z)`.
3. **Tổng Thực tế & Tiến độ lũy kế**: hiển thị `totalActualQuantity` + badge `% paceRateToDate` tô màu chuẩn **Xanh ($\ge 100\%$) / Vàng ($85\text{–}99.9\%$) / Đỏ ($< 85\%$)**.
4. **Sức khỏe tiến độ theo dòng** *(bấm được để lọc nhanh)*: 3 pill đếm số dòng **Xanh (`green`)** · **Vàng (`yellow`)** · **Đỏ (`red`)**.
5. **Khả năng hoàn thành mục tiêu ban đầu** *(bấm được để lọc nhanh)*: đếm số dòng **`Không kịp (Đỏ)`** · **`Sấp xỉ (Vàng)`** · **`Kịp / Xong (Xanh)`**.

#### 3.1.3. Lưới Bảng Timeline (`PlanTimelineTable`) & Ô Ngày 2 Tầng (`PlanDayCell`)
- **Nhóm hiển thị**: Nhóm các dòng kế hoạch theo từng **Xưởng** (có header xưởng: mã xưởng, tên xưởng, công suất ngày `dailyCapacity`, nút mở nhanh TV Xưởng cho xưởng đó).
- **Dòng tổng tải theo ngày ở cuối mỗi nhóm xưởng**:
  - Tổng `KH` và tổng `TT` của xưởng trong từng ngày.
  - Nếu `totalPlanned > workshop.dailyCapacity` (khi `dailyCapacity > 0`) $\to$ tô nền cảnh báo quá tải (`orange-50 / orange-950/40`, chữ `orange-600`, tooltip: *"Vượt công suất xưởng: 520 / 500 sp/ngày"*).
- **Cột cố định trái (`sticky left-0`) của mỗi dòng sản phẩm (`PlanProductRow`)**:
  1. **Mã PO & Khách hàng**: `poCode` (link mở tab chi tiết PO) + `customerName` + badge cảnh báo nếu PO/SP bị hủy sau khi lên KH.
  2. **Mã SP & Tên SP**: `productCode` + `productName` + badge `category` + tag phụ nếu mã hàng chia nhiều xưởng/tháng (VD: `Đơn PO: 900 sp • 3 đợt`).
  3. **KH ban đầu / Đã rải**: số `plannedQuantity` (in đậm) + dòng phụ `Rải: scheduledQuantity` (nếu lệch hiện `±Z` màu nhạt để TPKH biết nhưng không báo lỗi).
  4. **Thực tế & % Hoàn thành (Xanh / Vàng / Đỏ)**:
     - Số lớn: `totalActualQuantity` + **`% completionRateVsInitialPlan`** (so với kế hoạch ban đầu).
     - Pill tiến độ đến hiện tại: **`paceRateToDate%`** tô màu **Xanh ($\ge 100\%$)** / **Vàng ($85\text{–}99.9\%$)** / **Đỏ ($< 85\%$)**.
     - Hover mở Popover đối chiếu đủ 3 cấp: Tiến độ lũy kế dòng, Hoàn thành mục tiêu dòng, và Tổng tiến độ toàn đơn PO của mã hàng (`productOverall`: VD `310 / 900 sp`).
  5. **Khả năng hoàn thành mục tiêu ban đầu (`PlanFeasibilityBadge`)**:
     - Badge trạng thái rõ ràng:
       - **Xanh (`Đã xong` / `Kịp mục tiêu`)**
       - **Vàng (`Sấp xỉ — cần tăng tốc`)**
       - **Đỏ (`Không kịp — trễ X ngày`)**
     - Click/hover mở Popover chi tiết:
       - Tốc độ thực tế TB hiện tại: `avgDailyActual` sp/ngày (trên `activeProductionDays` ngày đã chạy).
       - Còn lại cần chạy: `remainingToInitialPlan` sp trong `remainingWorkingDays` ngày làm việc.
       - Cần chạy tối thiểu: `requiredDailyRate` sp/ngày (so với công suất xưởng `dailyCapacity`).
       - Dự kiến tổng đạt tại `targetEndDate`: `projectedTotal / plannedQuantity` (`projectedCompletionRate%`).
       - Ngày dự kiến hoàn thành: `projectedFinishDate` (ghi rõ có trễ `endDate` / `productDeadline` / `poDeadline` hay không).
       - Nút tắt cho `SA`/`TPKH`: *"Mở Điều chỉnh động"* / *"Chuyển xưởng"*.
  6. **Ghi chú**: hiển thị đúng `plan.note` (rút gọn 1 dòng + tooltip xem đầy đủ).
  7. **Hành động**: nút `⋯` (Sửa kế hoạch, Điều chỉnh động, Máy tính A/B, Chuyển xưởng, Lịch sử chỉnh sửa `EntityHistoryButton`, Xóa kế hoạch).
- **Các cột ngày (`PlanDayCell` — 2 tầng trực quan)**:
  - **Tầng trên (`KH`)**:
    - Hiển thị `plannedQuantity` (để trống nếu `0`).
    - Nếu `isManualOverride === true`: hiện icon ổ khóa nhỏ 🔒 góc phải trên (hover hiện *"Đã khóa tay — bấm chuột phải hoặc click icon để mở khóa"*).
    - `SA`/`TPKH` bấm vào để sửa số inline $\to$ nhấn `Enter` hoặc blur gọi `PATCH /production-plans/:id/days` (tự động set `isManualOverride = true`).
  - **Tầng dưới (`TT`)**:
    - Hiển thị `actualQuantity` (in đậm) + tô nền theo trạng thái **Xanh / Vàng / Đỏ** của ngày đó:
      - **Xanh (`green`, $\ge 100\%$)**: `bg-success-50 text-success-700 dark:bg-success-500/15 dark:text-success-400`
      - **Vàng (`yellow`, $85\text{–}99.9\%$)**: `bg-warning-50 text-warning-700 dark:bg-warning-500/15 dark:text-warning-400`
      - **Đỏ (`red`, $< 85\%$ hoặc ngày quá khứ có KH nhưng TT = 0)**: `bg-error-50 text-error-700 dark:bg-error-500/15 dark:text-error-400`
      - **Hôm nay đang chạy (`planDate === todayVN` & `actual === 0`)**: viền `ring-2 ring-brand-500`, nền trung tính (không báo đỏ sớm).
      - **Chủ nhật**: nền `bg-gray-100 dark:bg-gray-800/60` kèm ký hiệu `CN` ở header cột.
    - `SA`/`TPKH` (mọi ngày) và `NVKH` (chỉ xưởng được phân công & `planDate <= todayVN`) bấm trực tiếp vào ô tầng dưới để nhập số thực tế $\to$ phím `Enter` / `Tab` lưu nhanh qua `PATCH /production-plans/:id/actuals` và chuyển focus sang ô kế tiếp (hỗ trợ chấm sản lượng nhanh liên tục hàng chục mã trong vài giây!).
    - Nếu người dùng nhập sai hoặc gặp `409 STALE_PLAN_VERSION` $\to$ hiển thị toast thông báo rõ và tự refetch dữ liệu mới nhất.

---

### Màn hình 2 — Modal Lập & Sửa Kế Hoạch Fullscreen (`CreateEditPlanModal`)
*(Chỉ `SA` & `TPKH`)*

1. **Khu vực chọn Sản phẩm PO & Xưởng (khi tạo mới)**:
   - Autocomplete tìm kiếm `GET /production-plans/po-products` theo Mã PO, Mã SP, Tên SP, Khách hàng (chỉ hiển thị PO đã thoát trạng thái Nháp và chưa hủy).
   - Ngay khi chọn sản phẩm, hiển thị **Thẻ tóm tắt cơ cấu PO**:
     - Tổng đơn PO (`orderQuantity`, VD `900 sp`) + phân rã nhanh từng màu × size (VD: *Xanh: S 100 / M 100 / L 100 = 300; Đỏ: S 200 / M 200 / L 200 = 600*).
     - Thanh tiến độ phân bổ đơn: *Đã lên KH ở các đợt khác: 400 sp (Xưởng AS1 T04/2026) — Còn chưa phân bổ: 500 sp*.
   - Chọn **Xưởng sản xuất** (chỉ xưởng `active`, hiện kèm công suất ngày `dailyCapacity`).
2. **Khu vực cấu hình mục tiêu tự do & Đa tháng**:
   - Nhập tự do **`SL kế hoạch ban đầu (plannedQuantity)`**, `startDate`, `endDate`, `note`.
   - Nút **`+ Tháng tiếp theo`**: thêm ngay một tab/khối tháng kế tiếp (`planMonth + 1`, tự vượt năm `12 -> 01`) để TPKH rải liền mạch 1 đơn dài qua nhiều tháng trong cùng một lần lưu (`POST /production-plans/batch`).
   - 3 nút phân bổ nhanh theo công thức chuẩn Mục 6 Tài liệu 01:
     - **Chia đều (`EVEN`)**
     - **Theo công suất tối đa (`MAX_CAPACITY`)** *(có ô chỉnh công suất rải)*
     - **Tăng tốc khởi động (`RAMP_UP`: 50% – 75% – 100%)**
3. **Lưới chỉnh sửa ngày tương tác cao**:
   - Thanh đối chiếu trực tiếp (không khóa nút Lưu): `Mục tiêu ban đầu: 400 | Tổng đã rải các ngày: 395 | Chênh lệch: -5`.
   - Hỗ trợ **2D Drag-to-Fill** (kéo góc dưới phải ô ngày để copy nhanh sang các ngày tiếp theo, tự động bỏ qua Chủ nhật trừ khi giữ phím `Alt`).
   - Hỗ trợ **Undo (`Ctrl+Z`, tối đa 20 bước)** và nút **Mở khóa tất cả ô khóa tay**.
   - Nếu đang ở chế độ **Sửa kế hoạch đã có `actual_quantity`**: các ngày đã có sản lượng thực tế vẫn hiển thị số `TT` mờ phía dưới để TPKH nhìn đối chiếu khi điều chỉnh kế hoạch, cam kết **không bao giờ làm mất `actual_quantity`**.

---

### Màn hình 3 — Panel Điều Chỉnh Động & Tràn Tháng (`DynamicAdjustPanel`)
*(Chỉ `SA` & `TPKH`)*

- **Tác vụ 1 — Tái cân đối nhanh (`recalculate`)**: 1 nút bấm để phân bổ phần thiếu/dư của các ngày đã qua sang các ngày tương lai chưa khóa tay; hiển thị rõ danh sách ngày được cập nhật và cảnh báo nếu ngày nào vượt `dailyCapacity`.
- **Tác vụ 2 — Tái phân bổ mạnh & Tràn tháng (`redistribute`)**:
  - Nhập `dailyTarget` (gợi ý sẵn 2 nút nhanh: *"Theo năng suất TB thực tế (`avgDailyActual`)"* và *"Theo mức tối thiểu để kịp hạn (`requiredDailyRate`)"*).
  - Chọn ngày bắt đầu rải (`startDate`), bật/tắt `Tính cả Chủ nhật`, bật/tắt `Cho phép tràn sang tháng sau (Spillover)`, bật/tắt `Ghi đè ô khóa tay`.
  - **Banner cảnh báo `monthlyWarning`**: nếu tắt `Spillover` mà còn sản lượng dư không rải hết trong tháng $\to$ hiển thị banner vàng/đỏ nổi bật nêu chính xác số lượng còn dư + nút bật nhanh `Spillover`.
  - Khi lưu, hiển thị tóm tắt các tháng kế tiếp vừa được tạo mới hoặc cập nhật do tràn tháng.

---

### Màn hình 4 — Drawer Máy Tính Dự Báo & So Sánh A/B (`PlanCalculatorDrawer`, phím tắt `Ctrl+M`)
*(Mọi role có quyền xem; chỉ `SA`/`TPKH` có nút "Áp dụng sang Điều chỉnh động")*

- Mở dạng slide-over Drawer bên phải (không mất ngữ cảnh bảng chính).
- Hiển thị thông số nền của dòng đang chọn (`plannedQuantity`, `totalActualQuantity`, `remainingToInitialPlan`, `avgDailyActual`, `workshop.dailyCapacity`, `endDate`, `productDeadline`, `poDeadline`).
- **4 chế độ mô phỏng**:
  1. Theo sản lượng/ngày (`BY_DAILY_RATE`)
  2. Theo ngày mục tiêu (`BY_END_DATE`)
  3. Theo số công nhân & định mức/người (`BY_WORKERS`)
  4. Theo giờ tăng ca & Chủ nhật (`BY_OVERTIME`)
- **Chế độ So sánh song song Kịch bản A vs Kịch bản B**: đặt 2 cột kết quả cạnh nhau (Ngày hoàn thành dự kiến, Số ngày làm việc, % tải xưởng, Có tràn tháng không, Có trễ `endDate` / `productDeadline` / `poDeadline` không, Màu đánh giá Xanh/Vàng/Đỏ).
- Gọi `POST /production-plans/:id/forecast` (chỉ đọc, debounce `300ms`).

---

### Màn hình 5 — Modal Chuyển Xưởng (`TransferWorkshopModal`)
*(Chỉ `SA` & `TPKH`)*

- Hiển thị thẻ **Xưởng nguồn**: tên xưởng, KH ban đầu, đã thực hiện (`totalActualQuantity`), phần còn lại có thể chuyển (`maxTransferable`).
- Form **Xưởng đích**:
  - Dropdown chọn xưởng đích (`active`, loại trừ xưởng nguồn, hiển thị kèm `dailyCapacity` và tải hiện tại của tháng).
  - Ô nhập `transferQuantity` (mặc định = `maxTransferable` để chuyển toàn phần; cho nhập nhỏ hơn để chia tải).
  - Chọn tháng/năm đích, `targetStartDate`, `targetEndDate`, cơ chế phân bổ ngày (`EVEN` / `MAX_CAPACITY` / `RAMP_UP`), và ghi chú.
- Khối **Tóm tắt tác động** trước khi bấm Xác nhận:
  - Xưởng nguồn sẽ giảm KH ban đầu từ `A` $\to$ `A - Q` và giữ nguyên `totalActualQuantity` đã sản xuất.
  - Xưởng đích sẽ tạo mới (hoặc cộng dồn nếu đã có dòng cùng kỳ) và tự động rải `Q` sản phẩm vào các ngày làm việc.

---

### Màn hình 6 — Modal Xác Nhận Xóa 2 Lớp (`DeletePlanConfirmModal`)
*(Chỉ `SA` & `TPKH`)*

- **Trường hợp A (`totalActualQuantity === 0`)**:
  - Hộp thoại xác nhận chuẩn: *"Bạn có chắc chắn muốn xóa kế hoạch sản phẩm `[productCode]` tại `[workshopName]` tháng `[month]/[year]`?"*
- **Trường hợp B (`totalActualQuantity > 0` HOẶC server trả `409 PLAN_HAS_ACTUAL_PRODUCTION`)**:
  - Giao diện **Cảnh báo Nguy hiểm (Destructive Alert)**:
    - Header màu đỏ (`error-600`) với icon cảnh báo tam giác.
    - Khối thông tin tóm tắt dữ liệu sẽ bị mất:
      - Sản phẩm: `[productCode] — [productName]` (`[poCode]`)
      - Xưởng & Kỳ: `[workshopName]` — Tháng `[month]/[year]`
      - **Sản lượng thực tế đã ghi nhận: `[totalActualQuantity]` sản phẩm trong `[daysWithActualCount]` ngày sản xuất**
    - Thông điệp rõ ràng: **"Cảnh báo: Nếu bạn xóa kế hoạch này, toàn bộ dữ liệu lịch sử sản xuất thực tế của xưởng cho kế hoạch này sẽ bị mất vĩnh viễn và không thể khôi phục trên bảng kế hoạch. Bạn có đồng ý xóa không?"**
    - Checkbox xác nhận bắt buộc: *"Tôi hiểu sẽ mất toàn bộ dữ liệu lịch sử sản xuất xưởng và đồng ý xóa."*
    - Nút **`Đồng ý xóa vĩnh viễn`** (chỉ bật khi đã tick checkbox) $\to$ gọi `DELETE /production-plans/:id?force=true`.

---

### Màn hình 7 — Modal Phân Công Xưởng Cho NVKH (`WorkshopAssignmentsModal`)
*(Chỉ `SA` & `TPKH`)*

- Nút mở ngay trên `PlanHeaderBar`: **`Phân công xưởng NVKH`**.
- **Bố cục 2 cột (Master–Detail)**:
  - **Cột trái (Danh sách Nhân viên Kế hoạch — `NVKH`)**:
    - Ô tìm kiếm theo họ tên / email.
    - Mỗi dòng nhân viên hiện: Họ tên, email, badge **`X / N xưởng`** (VD `5 / 15 xưởng`; tô vàng nhạt nếu `0 xưởng`).
  - **Cột phải (Danh sách Xưởng phụ trách của NVKH đang chọn)**:
    - Header hiện tên nhân viên + ô tìm kiếm xưởng + nút nhanh **`Chọn tất cả`** / **`Bỏ chọn tất cả`**.
    - Danh sách tất cả xưởng `active` dạng checklist 2 cột (hiện `workshopCode`, `name`, `dailyCapacity`, số lượng kế hoạch đang chạy).
    - Ô nhập `Lý do thay đổi` (tùy chọn, dùng cho Audit Log).
    - Nút **`Lưu phân công`** $\to$ gọi `PUT /production-plans/workshop-assignments/:userId`.
    - Thông báo toast: *"Đã cập nhật phân công 5 xưởng cho Trần Thị B. Phạm vi hiển thị của nhân viên sẽ tự động đồng bộ ngay lập tức."*

---

### Màn hình 8 — Chế Độ TV Xưởng Fullscreen (`WorkshopDisplayOverlay`)
*(Tất cả role có quyền xem; `NVKH` chỉ chọn được các xưởng trong `assignedWorkshops`)*

- Kích hoạt Fullscreen (`document.documentElement.requestFullscreen()`), nền tối độ tương phản cao (`gray-950`) để nhìn rõ từ khoảng cách 5–10m trên màn hình xưởng.
- Header: Tên Xưởng cỡ lớn, Đồng hồ ngày giờ Việt Nam realtime, trạng thái kết nối SSE (chấm xanh *"Đang đồng bộ trực tiếp"* / chấm cam *"Đang kết nối lại..."*), nút bật/tắt tự cuộn (Auto-scroll), nút thoát Fullscreen (`ESC`).
- Nội dung:
  - 3 bảng số cỡ lớn cho **Hôm nay (`todayVN`)**: Mục tiêu hôm nay, Thực tế hôm nay, `% Hoàn thành hôm nay` (nền Xanh / Vàng / Đỏ nổi bật).
  - Danh sách các mã hàng đang chạy tại xưởng trong tháng: thanh progress bar cỡ lớn hiển thị `% Hoàn thành KH ban đầu`, `% Tiến độ đến nay` (Xanh/Vàng/Đỏ) và badge `Kịp mục tiêu` / `Cần tăng tốc` / `Nguy cơ trễ`.
- Tự động cập nhật ngay lập tức khi `NVKH` hoặc `TPKH` chấm sản lượng từ máy khác (thông qua `useProductionPlanEvents`).

---

### Màn hình 9 — Modal Nhập & Xuất Excel (`ImportPlansModal` & `ExportPlansModal`)

- **`ImportPlansModal`** *(Chỉ `SA` & `TPKH`)*:
  - **Bước 1**: Nút tải file mẫu (`GET /production-plans/import/template`), vùng kéo thả file `.xlsx` ($\le 10\text{MB}$), chọn chế độ `PATCH` (cập nhật/thêm mới, giữ nguyên thực tế) hoặc `REPLACE_MONTH`, bấm **`Kiểm tra dữ liệu (Dry-run)`**.
  - **Bước 2 (Xem trước & Báo lỗi)**:
    - Hiển thị 4 số liệu: Tổng dòng, Hợp lệ (Tạo mới / Cập nhật), Số dòng lỗi.
    - Nếu `errors.length > 0`: hiện bảng lỗi chi tiết (`Số dòng Excel`, `Cột`, `Nội dung lỗi tiếng Việt`) và **khóa nút Xác nhận nhập** cho tới khi người dùng sửa file và tải lại.
    - Nếu `errors.length === 0`: bật nút **`Xác nhận nhập vào hệ thống`** (`dryRun=false`).
- **`ExportPlansModal`**:
  - Chọn chế độ xuất: `1 tháng hiện tại`, `Gộp nhiều tháng liền mạch`, hoặc `Tách mỗi tháng 1 sheet`.
  - Chọn phạm vi xưởng (mặc định theo bộ lọc hiện tại; `NVKH` chỉ chọn được các xưởng trong scope của mình).
  - Bấm **`Tải file Excel (.xlsx)`** $\to$ tải binary trực tiếp từ `GET /production-plans/export`.

---

## 4. Đồng Bộ Realtime (`useProductionPlanEvents`) & Chiến Lược Cache TanStack Query

1. **Kết nối SSE**: mở khi người dùng ở `/plans` (hoặc đang bật `WorkshopDisplayOverlay`), tự đóng khi rời trang (cleanup `AbortController`).
2. **Tự động Invalidate Cache theo sự kiện**:
   - `plans:created` / `plans:updated` / `plans:actuals_updated` / `plans:deleted` / `plans:redistributed` / `plans:transferred` / `plans:imported` $\to$ invalidate `productionPlanKeys.lists()` và `productionPlanKeys.workshops()` (debounce `300ms` nếu nhiều sự kiện dồn dập).
   - **`scope:updated`** *(dành riêng cho `NVKH` khi `TPKH`/`SA` vừa thay đổi danh sách xưởng phụ trách)*:
     - Invalidate ngay `productionPlanKeys.myScope()`, `productionPlanKeys.workshops()`, và `productionPlanKeys.lists()`.
     - Nếu `workshopId` đang chọn trong `productionPlanUiStore` không còn thuộc `assignedWorkshops` mới $\to$ tự reset về `null` (tất cả xưởng được gán) và hiện toast thông báo *"Danh sách xưởng phụ trách của bạn vừa được Trưởng phòng Kế hoạch cập nhật."*
3. **Đồng bộ Đa Tab & Offline/Reconnect**: khi kết nối SSE bị đứt rồi nối lại thành công, tự gọi `queryClient.invalidateQueries({ queryKey: productionPlanKeys.all })` để đảm bảo không bỏ lỡ bất kỳ thay đổi nào trong thời gian mất mạng.

---

## 5. Quy Chuẩn Giao Diện Light & Dark Mode (TailAdmin Tokens)

Toàn bộ màu sắc sử dụng biến token của [`FE-TAMI/src/index.css`](../../../FE-TAMI/src/index.css) (tuyệt đối không hard-code mã hex không tương thích Dark Mode):

| Trạng thái / Thành phần | Light Mode | Dark Mode |
| :--- | :--- | :--- |
| **Xanh — Đạt / Vượt plan ($\ge 100\%$)** | `bg-success-50 text-success-700 border-success-200` | `dark:bg-success-500/15 dark:text-success-400 dark:border-success-500/30` |
| **Vàng — Sấp xỉ plan ($85\text{–}99.9\%$)** | `bg-warning-50 text-warning-700 border-warning-200` | `dark:bg-warning-500/15 dark:text-warning-400 dark:border-warning-500/30` |
| **Đỏ — Dưới 85% / Không kịp mục tiêu** | `bg-error-50 text-error-700 border-error-200` | `dark:bg-error-500/15 dark:text-error-400 dark:border-error-500/30` |
| **Quá tải công suất xưởng** | `bg-orange-50 text-orange-700 border-orange-200` | `dark:bg-orange-500/15 dark:text-orange-400 dark:border-orange-500/30` |
| **Hôm nay (`todayVN`)** | `ring-2 ring-brand-500 bg-brand-50/40` | `dark:ring-brand-400 dark:bg-brand-500/10` |
| **Chủ nhật (`CN`)** | `bg-gray-100 text-gray-400` | `dark:bg-gray-800/70 dark:text-gray-500` |
| **Nền bảng & Cột Sticky** | `bg-white border-gray-200` | `dark:bg-gray-900 dark:border-gray-800` |
