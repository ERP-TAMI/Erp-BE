# 01 — Đặc Tả Nghiệp Vụ, Công Thức Tính Toán & Dynamic Engine

> **Thuộc bộ tài liệu:** Đặc tả Chuẩn Phân hệ Kế Hoạch Sản Xuất (`erp-be` + `FE-TAMI`)  
> **Chỉ mục tổng:** [00_khsx_master_index.md](./00_khsx_master_index.md)  
> **Tài liệu liên quan:** [02 — Database & RBAC](./02_khsx_database_and_rbac_spec.md) · [03 — API & Realtime](./03_khsx_api_and_realtime_spec.md) · [04 — Frontend UX](./04_khsx_frontend_ux_spec.md)

---

## 1. Phạm Vi Nghiệp Vụ & Mô Hình Đối Tượng

Phân hệ **Kế Hoạch Sản Xuất (KHSX)** quản lý việc phân bổ sản lượng của từng **Sản phẩm trong Đơn hàng (`purchase_order_products`)** xuống các **Xưởng sản xuất (`workshops`)** theo từng **Tháng/Năm (`plan_year`, `plan_month`)** và chi tiết hóa tới từng **Ngày sản xuất (`plan_date`)**.

```mermaid
flowchart LR
    PO["Đơn hàng (PO)\npurchase_orders"] --> POP["Mã sản phẩm PO\npurchase_order_products"]
    POP --> COL["Màu × Size\ncolor_sizes.quantity"]
    COL -. "Tổng = orderQuantity\n(VD: 900 sp)" .-> PLAN
    WS["Xưởng sản xuất\nworkshops (daily_capacity)"] --> PLAN["Dòng Kế hoạch Tháng/Xưởng\nproduction_plans\n(planned_quantity: SL mục tiêu tự do)"]
    PLAN --> DAY["Lịch chi tiết theo Ngày\nproduction_plan_days\n(plan_date, planned_quantity,\nactual_quantity, is_manual_override)"]
```

### 1.1. Nguyên tắc định danh một dòng kế hoạch
- Khóa duy nhất nghiệp vụ: **`(product_id, workshop_id, plan_year, plan_month)`**.
- **Một sản phẩm PO có thể tách ra nhiều dòng kế hoạch** theo 2 chiều:
  1. **Đa xưởng trong cùng một tháng**: VD mã `SP-01` (900 sp) chia Xưởng A chạy 500 sp và Xưởng B chạy 400 sp trong tháng 04/2026.
  2. **Đa tháng trong cùng một xưởng (hoặc nhiều xưởng)**: VD Xưởng A chạy 300 sp trong tháng 04/2026 và chạy tiếp 200 sp trong tháng 05/2026.
- Không cho phép tồn tại 2 dòng kế hoạch trùng đồng thời cả 4 yếu tố `(product_id, workshop_id, plan_year, plan_month)`.

---

## 2. Điều Kiện Đơn Hàng (PO) & Sản Phẩm PO Được Phép Lên Kế Hoạch

> [!IMPORTANT]
> **Lưu ý đặc thù mã nguồn `erp-be` (tránh bẫy lọc nhầm):**  
> Trong [`database.enums.ts`](../../src/common/enums/database.enums.ts) và [`entity-audit.config.ts`](../../src/features/audit/entity-audit.config.ts):
> - `PurchaseOrder.status` có trạng thái **Nháp** là `draft`; các trạng thái xử lý khác là `pending_rd` (Chờ R&D), `in_progress` (Đang xử lý), `closed` (Khóa), `cancelled` (Đã hủy).
> - `PurchaseOrderProduct.status` khi mới tạo trong `purchase-orders.service.ts` được khởi tạo mặc định là `ProductStatus.DRAFT`, và UI `FE-TAMI` gộp `draft` / `in_review` / `sampling` cùng hiển thị là **"Đang xử lý"** (chỉ phân biệt với `closed` = Khóa và `cancelled` = Đã hủy).
>
> Vì vậy, điều kiện "nháp thì chưa được lên kế hoạch" **phải kiểm tra ở cấp Đơn hàng (`purchase_orders.status`)**, KHÔNG chặn `purchase_order_products.status = 'draft'`.

### 2.1. Quy tắc kiểm tra khi Tạo kế hoạch / Lấy danh sách sản phẩm PO khả dụng

| Tiêu chí | Giá trị hợp lệ để lên KHSX | Giá trị bị chặn | Mã lỗi khi vi phạm |
| :--- | :--- | :--- | :--- |
| **`purchase_orders.archived_at`** | `IS NULL` (chưa lưu trữ) | `IS NOT NULL` | `PO_ARCHIVED` (`400`) |
| **`purchase_orders.status`** | `pending_rd`, `in_progress`, `closed` | `draft` (Nháp), `cancelled` (Đã hủy) | `PO_DRAFT_NOT_ELIGIBLE` (`400`) / `PO_CANCELLED` (`400`) |
| **`purchase_order_products.status`** | `draft`, `in_review`, `sampling`, `closed` | `cancelled` (Sản phẩm đã hủy) | `PRODUCT_CANCELLED` (`400`) |
| **`workshops.status`** | `active` | `inactive` (Xưởng ngừng hoạt động) | `WORKSHOP_INACTIVE` (`400`) |

### 2.2. Hành vi khi PO / Sản phẩm / Xưởng đổi trạng thái SAU KHI đã có kế hoạch
- Nếu một PO hoặc sản phẩm đã lên KHSX, sau đó bị chuyển sang `cancelled` hoặc `archived`, hoặc Xưởng chuyển sang `inactive`:
  - Dữ liệu KHSX cũ **không bị tự động xóa** (giữ nguyên để đối chiếu sản lượng đã chạy).
  - Giao diện hiển thị badge cảnh báo tương ứng (VD: `PO đã hủy`, `SP đã hủy`, `Xưởng ngừng hoạt động`).
  - Hệ thống chặn thao tác tạo dòng mới / tràn tháng mới / chuyển sang xưởng `inactive`.
  - Việc sửa/xóa dòng cũ đã có trên lưới vẫn cho phép `TPKH`/`SA` xử lý dọn dẹp hoặc chốt số liệu.

---

## 3. Khái Niệm Sản Lượng & Quy Tắc Tách Rạch Ròi

Để xử lý triệt để bài toán 1 mã sản phẩm có nhiều màu × nhiều size và chia chạy qua nhiều xưởng/tháng mà vẫn cho phép TPKH nhập mục tiêu tự do, hệ thống chuẩn hóa **5 đại lượng sản lượng** riêng biệt:

### 3.1. Ví dụ chuẩn (Case minh họa xuyên suốt)
Giả sử mã sản phẩm `A01-TSHIRT` thuộc PO `PO-2026-001` có cơ cấu màu × size:
- **Màu Xanh**: Size S = `100`, Size M = `100`, Size L = `100` $\Rightarrow$ tổng màu Xanh = `300`
- **Màu Đỏ**: Size S = `200`, Size M = `200`, Size L = `200` $\Rightarrow$ tổng màu Đỏ = `600`

Khi đó:
$$\text{orderQuantity} = \sum_{\text{color}} \sum_{\text{size}} \text{quantity} = (100+100+100) + (200+200+200) = 900\text{ sản phẩm}$$

TPKH có thể phân bổ mã `A01-TSHIRT` (900 sp) như sau:
- **Dòng 1**: Xưởng A — Tháng 04/2026 — `plannedQuantity = 400`
- **Dòng 2**: Xưởng A — Tháng 05/2026 — `plannedQuantity = 200`
- **Dòng 3**: Xưởng B — Tháng 04/2026 — `plannedQuantity = 300`

### 3.2. Bảng định nghĩa 5 đại lượng cốt lõi

| Đại lượng | Tên trường JSON | Nguồn tính toán | Bản chất nghiệp vụ |
| :--- | :--- | :--- | :--- |
| **1. Tổng đơn PO của mã hàng** | `orderQuantity` | `SUM(purchase_order_product_color_sizes.quantity)` của `product_id` | Tổng số lượng khách đặt cho toàn bộ màu × size của sản phẩm (VD: `900`). Chỉ đọc từ PO. |
| **2. Tổng đã phân bổ toàn PO** | `totalAllocatedAcrossPlans` | `SUM(production_plans.planned_quantity)` của cùng `product_id` trên mọi xưởng & mọi tháng | Giúp TPKH biết trong `900` sp đã phân bổ bao nhiêu, còn dư `unallocatedOrderQuantity = orderQuantity - totalAllocatedAcrossPlans` (có thể âm nếu cố ý dự phòng hao hụt/chạy vượt đơn). |
| **3. Kế hoạch ban đầu của dòng (Mục tiêu tháng/xưởng)** | `plannedQuantity` | `production_plans.planned_quantity` (số nguyên $\ge 0$, **TPKH nhập tự do**) | Mục tiêu ban đầu giao cho dòng `(product, workshop, year, month)`. **KHÔNG bắt buộc** phải bằng `scheduledQuantity` và không ép bằng `orderQuantity`. |
| **4. Tổng đã rải theo ngày trong tháng** | `scheduledQuantity` | `SUM(production_plan_days.planned_quantity)` của dòng đó | Tổng kế hoạch chi tiết các ngày đã rải trong tháng. Hệ thống hiển thị độ lệch `scheduleGap = scheduledQuantity - plannedQuantity` để TPKH biết đang rải thiếu/đủ/vượt so với mục tiêu ban đầu. |
| **5. Sản lượng thực tế** | `totalActualQuantity` | `SUM(production_plan_days.actual_quantity)` của dòng đó | Tổng sản lượng thực tế xưởng đã hoàn thành trong tháng đó. |

> [!TIP]
> **Xử lý triệt để lỗi cộng trùng KPI (Legacy Bug #7):**  
> Khi tính KPI tổng đơn hàng trên bảng (nếu cùng 1 mã `A01-TSHIRT` xuất hiện ở cả Xưởng A và Xưởng B), **Tổng SL đơn hàng (`totalUniqueOrderQuantity`)** phải cộng theo **unique `productId`** (`900`), không cộng đúp thành `900 + 900 = 1800`. Trong khi đó **Tổng Kế hoạch tháng (`totalPlannedQuantity`)** cộng theo từng dòng (`400 + 300 = 700`).

---

## 4. Hệ Thống Đánh Giá Tiến Độ Xanh / Vàng / Đỏ (4 Cấp Độ) & Dự Báo Khả Năng Hoàn Thành

Đây là yêu cầu nghiệp vụ trọng tâm để TPKH nhìn lướt qua là biết ngay sản phẩm/ngày/xưởng nào đang chạy tốt hay có nguy cơ trễ mục tiêu ban đầu.

### 4.1. Ngưỡng phân loại chuẩn (Traffic Light Thresholds)

Định nghĩa một hàm chuẩn hóa duy nhất `classifyPerformance(rate)` áp dụng thống nhất trên cả BE và FE:

| Trạng thái (`status`) | Điều kiện tỷ lệ (`rate` = %) | Nhãn hiển thị | Mã màu (Light / Dark) | Ý nghĩa nghiệp vụ |
| :--- | :--- | :--- | :--- | :--- |
| **`green`** | `rate >= 100` | **Đạt / Vượt plan** (ghi rõ `Vượt plan` nếu `> 100%`, `Đạt plan` nếu `= 100%`) | `success-600` / `success-400` (Xanh lá) | Hoàn thành bằng hoặc vượt mục tiêu |
| **`yellow`** | `85 <= rate < 100` | **Sấp xỉ plan** | `warning-600` / `warning-400` (Vàng/Cam) | Đạt từ 85% đến dưới 100% so với plan, cần lưu ý bám sát |
| **`red`** | `rate < 85` | **Dưới 85% plan** | `error-600` / `error-400` (Đỏ) | Dưới 85% so với plan, cảnh báo chậm tiến độ nghiêm trọng |
| **`neutral`** | Không có mục tiêu (`target === 0` và `actual === 0`) hoặc ngày tương lai chưa có thực tế | **Chưa chạy / Trống** | `gray-400` / `gray-500` (Xám) | Chưa phát sinh dữ liệu để đánh giá |

> **Trường hợp biên `target === 0` nhưng `actual > 0`:**  
> Xưởng chạy sản lượng vào ngày không có kế hoạch (vd chạy bù Chủ nhật hoặc chạy ngoài kế hoạch) $\Rightarrow$ `rate = null` (hoặc hiển thị `Vượt ngoài KH`), trạng thái **`green`** (tín hiệu tích cực, vượt plan).

### 4.2. Áp dụng chi tiết ở 4 cấp độ

#### Cấp 1 — Đánh giá theo Từng Ngày (`dayHealth`)
Áp dụng cho từng ô `(plan_date)` trên bảng Timeline:
- Ngày **Chủ nhật** (hoặc ngày không có mục tiêu và không có thực tế): `neutral`.
- Ngày **tương lai** (`plan_date > todayVN`):
  - Nếu `actual_quantity === 0`: `neutral` (chưa đến ngày chạy).
  - Nếu `actual_quantity > 0` (hiếm, nhập sớm): tính theo tỷ lệ `actual / planned * 100`.
- Ngày **quá khứ hoặc hôm nay** (`plan_date <= todayVN`):
  - Nếu `planned_quantity > 0`:
    $$\text{dayRate} = \frac{\text{actual\_quantity}}{\text{planned\_quantity}} \times 100$$
    - Với **ngày hôm nay (`plan_date === todayVN`)** khi chưa nhập thực tế (`actual_quantity === 0`): hiển thị trạng thái `in_progress` (đang chạy trong ngày, viền xanh thương hiệu `brand-500`), **không tô đỏ oan** lúc sáng chưa nhập số; ngay khi có `actual_quantity > 0` hoặc qua ngày hôm sau thì áp dụng quy tắc Xanh / Vàng / Đỏ!
    - Với **ngày quá khứ (`plan_date < todayVN`)** mà `planned_quantity > 0` và `actual_quantity === 0`: `dayRate = 0%` $\Rightarrow$ **`red`** (bỏ trống chưa chạy / chưa nhập sản lượng).
  - Áp dụng ngưỡng chuẩn:
    - `dayRate >= 100%` $\Rightarrow$ **Xanh (`green`)**
    - `85% <= dayRate < 100%` $\Rightarrow$ **Vàng (`yellow`)**
    - `dayRate < 85%` $\Rightarrow$ **Đỏ (`red`)**

#### Cấp 2 — Đánh giá theo Sản phẩm trong Dòng Kế Hoạch Tháng/Xưởng (`planHealth`)
Mỗi dòng kế hoạch cung cấp **2 chỉ số song song** để TPKH không bị đánh lừa khi đang ở đầu tháng:

1. **Tỷ lệ hoàn thành so với Kế hoạch ban đầu (`completionRateVsInitialPlan`)**:
   $$\text{completionRateVsInitialPlan} = \begin{cases} \dfrac{\text{totalActualQuantity}}{\text{plannedQuantity}} \times 100 & \text{nếu } \text{plannedQuantity} > 0 \\ \text{null} & \text{nếu } \text{plannedQuantity} = 0 \end{cases}$$
   - Cho biết đã hoàn thành bao nhiêu % trên tổng mục tiêu ban đầu của tháng/xưởng (VD: 320 / 400 = `80%`).
   - Khi **tháng đã kết thúc** hoặc đã qua `endDate`, trạng thái dòng đánh giá trực tiếp theo `completionRateVsInitialPlan`.

2. **Tỷ lệ tiến độ lũy kế đến hiện tại (`paceRateToDate`)** — *quan trọng nhất khi tháng đang chạy*:
   - Gọi `cutoffDate`:
     - Nếu ngày hôm nay (`todayVN`) có `actual_quantity > 0` $\Rightarrow$ `cutoffDate = todayVN`.
     - Nếu ngày hôm nay (`todayVN`) chưa nhập `actual_quantity` (`= 0`) $\Rightarrow$ `cutoffDate = todayVN - 1 ngày` (tính tới hết ngày hôm qua để không phạt oan lúc đầu ngày).
   - Tính:
     $$\text{cumulativePlannedToDate} = \sum_{d \le \text{cutoffDate}} \text{day.planned\_quantity}$$
     $$\text{cumulativeActualToDate} = \sum_{d \le \text{cutoffDate}} \text{day.actual\_quantity}$$
     $$\text{paceRateToDate} = \frac{\text{cumulativeActualToDate}}{\text{cumulativePlannedToDate}} \times 100$$
   - Gán màu Xanh / Vàng / Đỏ cho **tiến độ hiện tại của dòng**:
     - `paceRateToDate >= 100%` $\Rightarrow$ **Xanh** (đang chạy đạt/vượt tiến độ)
     - `85% <= paceRateToDate < 100%` $\Rightarrow$ **Vàng** (đang sấp xỉ tiến độ)
     - `paceRateToDate < 85%` $\Rightarrow$ **Đỏ** (đang chậm dưới 85% tiến độ)
   - *Trường hợp chưa có ngày nào có `planned_quantity > 0` tới `cutoffDate`*: fallback sang đánh giá `completionRateVsInitialPlan` nếu có `actual > 0` (Xanh), hoặc `neutral` nếu chưa khởi chạy.

#### Cấp 3 — Đánh giá Tổng hợp theo Mã Sản Phẩm PO xuyên suốt Đa Xưởng / Đa Tháng (`productOverallHealth`)
Tổng hợp trên toàn bộ các dòng `production_plans` có cùng `product_id` (VD: Xưởng A tháng 4 + Xưởng A tháng 5 + Xưởng B tháng 4 của mã `A01-TSHIRT` — tổng đơn `900` sp):
- `productTotalActual` = tổng `actual_quantity` của `product_id` trên mọi xưởng, mọi tháng.
- `productTotalPlanned` = tổng `planned_quantity` của `product_id` trên mọi xưởng, mọi tháng.
- `orderCompletionRate = productTotalActual / orderQuantity * 100%` (so với `900` sp khách đặt).
- `plannedAllocationRate = productTotalPlanned / orderQuantity * 100%` (đã lập kế hoạch đủ 900 sp chưa).
- Áp dụng cùng bảng màu Xanh / Vàng / Đỏ khi đối chiếu tổng tiến độ toàn đơn hàng của mã sản phẩm.

#### Cấp 4 — Đánh giá Khả Năng Hoàn Thành Mục Tiêu Ban Đầu (`completionFeasibility`)
Trả lời trực tiếp câu hỏi cốt lõi của TPKH: **"Với sản lượng & tốc độ thực tế hiện tại, dòng này có hoàn thành được mục tiêu ban đầu (`plannedQuantity`) đúng hạn hay không?"**

##### Các biến đầu vào (tính tại `todayVN` theo múi giờ `Asia/Ho_Chi_Minh`):
1. `remainingToInitialPlan` = $\max(0, \text{plannedQuantity} - \text{totalActualQuantity})$
2. `targetEndDate`: ưu tiên `plan.endDate` $\to$ nếu `null` thì lấy ngày cuối cùng có `day.planned_quantity > 0` $\to$ nếu vẫn không có thì lấy ngày làm việc cuối cùng của `(planYear, planMonth)`.
3. `remainingWorkingDays`: số ngày làm việc (thứ 2 – thứ 7, bỏ Chủ nhật) trong đoạn `[effectiveStart, targetEndDate]`, trong đó:
   - `effectiveStart = todayVN` nếu hôm nay chưa nhập `actual_quantity` (`actual === 0`) và hôm nay không phải Chủ nhật;
   - `effectiveStart = todayVN + 1 ngày` nếu hôm nay đã nhập `actual_quantity > 0`.
4. `activeProductionDays` = số ngày có `actual_quantity > 0` trong dòng kế hoạch (tới `todayVN`).
5. `avgDailyActual` = tốc độ chạy thực tế trung bình mỗi ngày sản xuất:
   $$\text{avgDailyActual} = \begin{cases} \dfrac{\text{totalActualQuantity}}{\text{activeProductionDays}} & \text{nếu } \text{activeProductionDays} > 0 \\ \text{null} & \text{nếu chưa có dữ liệu thực tế} \end{cases}$$
6. `requiredDailyRate` = tốc độ cần chạy mỗi ngày còn lại để kịp mục tiêu ban đầu:
   $$\text{requiredDailyRate} = \begin{cases} \left\lceil \dfrac{\text{remainingToInitialPlan}}{\text{remainingWorkingDays}} \right\rceil & \text{nếu } \text{remainingWorkingDays} > 0 \\ \infty & \text{nếu } \text{remainingWorkingDays} = 0 \text{ và } \text{remainingToInitialPlan} > 0 \end{cases}$$

##### Công thức dự báo & kết luận:
- **Sản lượng dự kiến đạt được tại `targetEndDate` (nếu giữ nguyên tốc độ thực tế hiện tại)**:
  - Nếu đã có `avgDailyActual`:
    $$\text{projectedTotal} = \text{totalActualQuantity} + \text{round}(\text{avgDailyActual} \times \text{remainingWorkingDays})$$
  - Nếu **chưa có ngày thực tế nào** (`activeProductionDays === 0`): dùng tổng mục tiêu các ngày còn lại đã rải (`remainingScheduled = SUM(day.planned_quantity) cho d >= effectiveStart`) để đánh giá kế hoạch hiện tại có đủ phủ `plannedQuantity` hay không:
    $$\text{projectedTotal} = \text{remainingScheduled}$$
- **Tỷ lệ hoàn thành dự kiến so với mục tiêu ban đầu**:
  $$\text{projectedCompletionRate} = \frac{\text{projectedTotal}}{\text{plannedQuantity}} \times 100$$
- **Ngày hoàn thành dự kiến (`projectedFinishDate`)**:
  - Nếu `remainingToInitialPlan === 0`: đã hoàn thành (ngày đạt đủ mục tiêu).
  - Nếu `avgDailyActual > 0`: cần thêm `extraDaysNeeded = ceil(remainingToInitialPlan / avgDailyActual)` ngày làm việc (bỏ Chủ nhật) kể từ `effectiveStart` $\Rightarrow$ suy ra ngày lịch cụ thể `projectedFinishDate` và số ngày trễ `delayWorkingDays` so với `targetEndDate` (và so với `product.deadline` / `po.deadline` nếu có).
- **Trạng thái khả năng hoàn thành (`feasibilityStatus`)**:

| `feasibilityStatus` | Điều kiện | Thông điệp hiển thị cho TPKH |
| :--- | :--- | :--- |
| **`completed`** (Xanh đậm) | `totalActualQuantity >= plannedQuantity` và `plannedQuantity > 0` | *Đã hoàn thành mục tiêu ban đầu (`X%`)* |
| **`on_track`** (Xanh) | `projectedCompletionRate >= 100%` VÀ (`workshop.dailyCapacity === 0` hoặc `requiredDailyRate <= workshop.dailyCapacity`) | *Dự kiến kịp / vượt mục tiêu ban đầu (dự kiến đạt `Y` / `P` sp = `Z%`)* |
| **`at_risk`** (Vàng) | `85% <= projectedCompletionRate < 100%` VÀ `remainingWorkingDays > 0` | *Sấp xỉ mục tiêu (dự kiến đạt `Z%`). Cần tăng tốc lên `R` sp/ngày trong `N` ngày còn lại* |
| **`off_track`** (Đỏ) | `projectedCompletionRate < 85%` HOẶC (`remainingWorkingDays === 0` và `remainingToInitialPlan > 0`) HOẶC (`workshop.dailyCapacity > 0` và `requiredDailyRate > workshop.dailyCapacity`) | *Không kịp mục tiêu ban đầu! Dự kiến đạt `Z%` (thiếu `K` sp), trễ khoảng `D` ngày làm việc — đề xuất dùng Điều chỉnh động / Chuyển xưởng* |
| **`not_started`** (Xám) | Chưa tới `startDate` và chưa có `actual` (trừ khi `scheduledQuantity < 85% * plannedQuantity` thì nhắc sớm) | *Chưa bắt đầu chạy* |

> **Ví dụ số kiểm chứng Cấp 4:**  
> Dòng Xưởng A tháng 04: `plannedQuantity = 400`, `targetEndDate = 2026-04-20`, `workshop.dailyCapacity = 50`.  
> Đến hết ngày `2026-04-12` (đã chạy `6` ngày làm việc): `totalActualQuantity = 180` $\Rightarrow$ `avgDailyActual = 30 sp/ngày`.  
> Còn `remainingToInitialPlan = 220` sp và còn `remainingWorkingDays = 6` ngày làm việc (từ 13/04 đến 20/04, trừ CN 19/04).  
> - `projectedTotal = 180 + 30 × 6 = 360` sp $\Rightarrow$ `projectedCompletionRate = 360 / 400 = 90%` (**Vàng — Sấp xỉ**).
> - `requiredDailyRate = ceil(220 / 6) = 37 sp/ngày` ($\le 50$ công suất xưởng $\Rightarrow$ vẫn có thể cứu kịp nếu tăng tốc từ 30 lên 37 sp/ngày!).  
> - `projectedFinishDate` nếu giữ 30 sp/ngày: cần `ceil(220/30) = 8` ngày làm việc $\Rightarrow$ xong ngày `2026-04-22` (trễ 2 ngày làm việc so với `2026-04-20`).

---

## 5. Quy Tắc Lịch, Ngày Làm Việc & Múi Giờ

1. **Múi giờ chuẩn hệ thống**: Toàn bộ BE và FE tính ngày "hôm nay" (`todayVN`) và thứ trong tuần theo **`Asia/Ho_Chi_Minh` (`UTC+7`)**, định dạng chuỗi ISO `YYYY-MM-DD` (không bao giờ truyền timestamp lệch UTC sang ngày hôm trước/hôm sau).
2. **Ngày làm việc mặc định**: **Thứ 2 đến Thứ 7** (`dayOfWeek ∈ [1..6]`). **Chủ nhật (`dayOfWeek === 0`)** là ngày nghỉ mặc định (bị bỏ qua khi phân bổ tự động, tái phân bổ, và đếm ngày làm việc).
3. **Ngoại lệ Chủ nhật (Tăng ca)**: TPKH vẫn được quyền **nhập tay trực tiếp** mục tiêu hoặc sản lượng thực tế vào ngày Chủ nhật nếu xưởng có tăng ca. Ô nhập tay đó sẽ đánh dấu `is_manual_override = true` (đối với `planned_quantity`) để Engine không xóa mất.
4. **Tính nhất quán Client–Server**: Tất cả thuật toán phân bổ ngày tự động ở FE (preview trong Modal) và BE (khi lưu / recalculate / redistribute) dùng chung một đặc tả công thức duy nhất để preview khớp từng đơn vị với kết quả lưu DB.

---

## 6. Ba Cơ Chế Phân Bổ Kế Hoạch Khi Lập Mới / Chỉnh Sửa

Khi TPKH nhập `plannedQuantity`, `startDate`, `endDate` trong Modal Lập/Sửa kế hoạch, hệ thống cung cấp 3 cơ chế phân bổ ngày tự động (chỉ ghi vào các ngày làm việc không bị khóa `is_manual_override = false`):

1. **Chia đều theo khoảng ngày (`EVEN`)**:
   - Đếm số ngày làm việc `N` (bỏ CN) trong `[startDate, endDate]`.
   - `base = Math.floor(qtyToDistribute / N)`, `rem = qtyToDistribute % N`.
   - `rem` ngày đầu tiên nhận `base + 1`, các ngày còn lại nhận `base`.
2. **Rải theo công suất tối đa (`MAX_CAPACITY`)**:
   - Người dùng nhập `dailyCapacityLimit` (mặc định lấy `workshop.dailyCapacity`, có thể sửa trong modal).
   - Đi tuần tự từng ngày làm việc từ `startDate` trở đi, mỗi ngày gán `min(remaining, dailyCapacityLimit)` cho đến khi hết `qtyToDistribute` hoặc hết `endDate` / hết tháng.
   - Nếu vượt quá cuối tháng hiện tại $\Rightarrow$ hiển thị gợi ý bấm **`+ Tháng tiếp theo`** để rải phần dư sang tháng kế tiếp!
3. **Đường cong tăng tốc khởi động (`RAMP_UP`)**:
   - Áp dụng cho mã hàng mới lên chuyền cần thời gian làm quen thao tác:
     - Ngày làm việc 1: trọng số `0.5`
     - Ngày làm việc 2: trọng số `0.75`
     - Từ ngày làm việc 3 trở đi: trọng số `1.0`
   - Tính sản lượng thô theo tỷ lệ trọng số `floor(qty * w_i / sumW)`, phần dư làm tròn cộng dần từ ngày có trọng số cao nhất để tổng bằng đúng `qtyToDistribute`.
4. **Tự do chỉnh sửa từng ô & 2D Drag-to-Fill**:
   - Sau khi rải tự động (hoặc tự nhập tay từ đầu), TPKH được tự do sửa bất kỳ ô ngày nào, kéo thả 2D để sao chép giá trị sang các ngày/tháng lân cận, và **Undo (`Ctrl+Z`, tối đa 20 bước)** ngay trong Modal.
   - Như đã chốt nghiệp vụ: **KHÔNG chặn lưu** khi `SUM(days.planned_quantity) !== plannedQuantity`, chỉ hiển thị rõ bộ đếm so sánh `Đã rải: X / Mục tiêu: Y (chênh lệch ±Z)`.

---

## 7. Đặc Tả Dynamic Target Engine (Điều Chỉnh Động, Tràn Tháng & Dự Báo)

### 7.1. Nguyên tắc bất biến của Dynamic Engine
1. **Bảo vệ tuyệt đối ô khóa tay (`is_manual_override = true`)**: Mọi thao tác tự động (`recalculate`, `redistribute`, `spillover`) **KHÔNG BAO GIỜ** ghi đè các ngày đã được TPKH khóa tay, trừ khi TPKH chủ động gọi hành động "Mở khóa ô" (`unlock`) hoặc bật tùy chọn `overrideLockedDays = true`.
2. **Cố định lịch sử**: Các ngày quá khứ (`plan_date < todayVN`) không bị thay đổi `planned_quantity` khi chạy tái phân bổ tự động. Ngày hôm nay (`todayVN`) cũng được giữ cố định nếu đã có `actual_quantity > 0`.
3. **Làm tròn không thất thoát**: Luôn phân phối phần dư (`remainder`) vào các ngày đầu tiên trong tập ngày mục tiêu sao cho tổng số lượng sau phân bổ khớp tuyệt đối.

### 7.2. Tự động tái cân đối nhẹ (`recalculate`)
- Kích hoạt khi TPKH bấm "Tái cân đối phần thiếu/dư" hoặc khi bật chế độ tự động cân đối sau khi nhập thực tế:
  - Tính `shortfall = SUM(day.planned_quantity - day.actual_quantity)` trên các ngày đã chạy (`d <= cutoffDate`).
  - Tìm các ngày tương lai còn trống khóa (`d > cutoffDate`, không phải CN, `is_manual_override = false`) trong phạm vi `endDate` (hoặc cuối tháng).
  - Cộng bù `shortfall` (nếu thiếu) hoặc giảm tải tương ứng (nếu vượt, không giảm xuống `< 0`) đều vào các ngày mục tiêu.
  - Nếu tổng ngày mục tiêu sau khi cộng bù vượt `workshop.dailyCapacity` (khi `dailyCapacity > 0`), trả về cờ cảnh báo `capacityExceededDays[]` kèm đề xuất mở **Panel Điều chỉnh động** để tăng năng suất hoặc cho tràn tháng (`Spillover`).

### 7.3. Máy tính Dự báo & So sánh A/B (`forecast` — 4 chế độ, chỉ đọc)
Không ghi DB, nhận đầu vào `(planId, mode, params)` và trả về lịch giả lập đầy đủ + tổng kết so sánh:

| Mode | Tham số chính | Logic tính toán |
| :--- | :--- | :--- |
| **`BY_DAILY_RATE`** | `dailyRate` (hoặc tự lấy `avgDailyActual`) | Với tốc độ `dailyRate` sp/ngày từ `effectiveStart`, tính cần bao nhiêu ngày làm việc và ngày kết thúc dự kiến `projectedEndDate` (có vượt tháng, có trễ `deadline` không). |
| **`BY_END_DATE`** | `targetEndDate` (mặc định `plan.endDate` hoặc `product.deadline`) | Đếm số ngày làm việc từ `effectiveStart` tới `targetEndDate` $\Rightarrow$ suy ra `requiredDailyRate` cần đạt và so sánh với `workshop.dailyCapacity` (cảnh báo quá tải). |
| **`BY_WORKERS`** | `workerCount`, `outputPerWorkerPerDay` | Tính `dailyRate = floor(workerCount * outputPerWorkerPerDay)` rồi suy ra ngày hoàn thành, % tải xưởng và cảnh báo trễ hạn. |
| **`BY_OVERTIME`** | `baseDailyRate`, `overtimeHoursPerDay`, `hourlyOutput`, `includeSundays` | Tính `effectiveDailyRate = baseDailyRate + floor(overtimeHoursPerDay * hourlyOutput)`; nếu `includeSundays = true` thì tính cả Chủ nhật vào ngày làm việc $\Rightarrow$ tính số ngày rút ngắn được so với chạy thường. |

- Kết quả trả về luôn bao gồm cảnh báo vượt tháng (`spillsIntoNextMonth`, `spilloverMonthCount`), cảnh báo trễ hạn (`exceedsPlanEndDate`, `exceedsProductDeadline`, `exceedsPoDeadline`), và mảng ngày dự kiến để FE so sánh song song **Kịch bản A vs Kịch bản B** (xóa hoàn toàn lỗi `"SẬM"` và lỗi thiếu `cn` của bản cũ).

### 7.4. Tái phân bổ mạnh & Tràn sang tháng sau (`redistribute` + `Spillover`)
Chạy trong **1 Database Transaction duy nhất** (`DataSource.transaction`):
1. Lấy lượng còn lại cần hoàn thành:
   `remainingQty = max(0, plan.plannedQuantity - totalActualQuantity - sumOfFutureLockedPlanned)` (hoặc theo tùy chọn `targetRemainingQty` TPKH truyền vào).
2. Đầu vào `dailyTarget` (sản lượng/ngày mới) + tùy chọn `includeSundays` (mặc định `false`) + `allowSpillover` (mặc định `true`).
3. Rải từ `effectiveStart` qua từng ngày làm việc mở khóa (`is_manual_override = false`) của tháng hiện tại, mỗi ngày `min(rem, dailyTarget)`.
4. **Cơ chế Spillover (Tràn tháng)**:
   - Nếu hết tháng hiện tại mà vẫn còn `rem > 0` và `allowSpillover = true`:
     - Tự động tìm hoặc tạo (`UPSERT`) dòng `production_plans` cho `(productId, workshopId, nextYear, nextMonth)` (hỗ trợ vượt năm `12/2026 -> 01/2027` và tràn tối đa tới 6 tháng liên tiếp để tránh vòng lặp vô hạn nếu `dailyTarget` quá nhỏ).
     - Tiếp tục rải `rem` vào các ngày làm việc của tháng kế tiếp, đồng thời cập nhật `planned_quantity` của dòng tháng tràn bằng đúng lượng đã tràn sang (nếu là dòng mới tạo) hoặc cộng thêm phần tràn (nếu đã tồn tại, trả cảnh báo rõ trong response).
   - **Dọn tháng thừa (Spillover Cleanup)**:
     - Ngược lại, nếu TPKH tăng `dailyTarget` giúp toàn bộ sản lượng thu gọn lại trong tháng hiện tại (không cần tràn nữa), các dòng tháng sau **chưa có `actual_quantity > 0`** và được tạo ra do tràn trước đó có thể được thu hồi về `0` / gợi ý xóa (không bao giờ tự xóa dòng tháng sau đã có sản lượng thực tế!).
5. **Cảnh báo mất cân đối (`monthlyWarning`)**:
   - Nếu `allowSpillover = false` và cuối tháng vẫn còn `unallocatedRemainder > 0`: trả về `monthlyWarning` tường minh (lượng chưa rải được + gợi ý bật tràn tháng hoặc tăng năng suất) để FE hiển thị banner cảnh báo (sửa triệt để Legacy Bug #11).

---

## 8. Nghiệp Vụ Chuyển Xưởng (`transferWorkshop`)

Khi một xưởng quá tải, gặp sự cố máy móc hoặc cần điều chuyển phần việc còn lại sang xưởng khác, `TPKH` hoặc `SA` thực hiện chuyển xưởng trong **1 Database Transaction**:

### 8.1. Điều kiện hợp lệ
- Xưởng đích (`targetWorkshopId`) phải đang `active` và **khác** xưởng nguồn (`sourcePlan.workshopId`).
- Số lượng chuyển `transferQuantity`:
  - Mặc định gợi ý = `max(0, sourcePlan.plannedQuantity - sourceTotalActual)` (toàn bộ phần còn lại chưa sản xuất của xưởng nguồn).
  - TPKH được phép chỉnh sửa `transferQuantity` (`1 <= transferQuantity <= sourcePlan.plannedQuantity - sourceTotalActual`) để **chuyển toàn phần hoặc chuyển một phần** (chia tải).
- Ngày bắt đầu tại xưởng đích (`targetStartDate`): mặc định là `todayVN` (hoặc ngày TPKH chọn), phải nằm trong tháng đích `(targetYear, targetMonth)` (mặc định cùng tháng với xưởng nguồn).

### 8.2. Các bước xử lý nguyên tử trong Transaction (sửa triệt để Legacy Bug #10)
1. **Xử lý xưởng nguồn (`sourcePlan`)**:
   - Giảm `sourcePlan.plannedQuantity = sourcePlan.plannedQuantity - transferQuantity`.
   - Nếu chuyển toàn bộ phần còn lại: đặt `planned_quantity = 0` cho các ngày tương lai chưa chạy (`plan_date >= effectiveStart`, giữ nguyên toàn bộ `actual_quantity` và lịch sử các ngày đã chạy!), cập nhật `sourcePlan.endDate = cutoffDate` (đảm bảo `endDate >= startDate`).
   - Nếu chuyển một phần: chạy tái phân bổ lại phần còn giữ của xưởng nguồn trên các ngày tương lai.
   - Ghi chú vết chuyển vào `sourcePlan.note` (tuỳ chọn hoặc lưu chính thức qua `AuditService`).
2. **Xử lý xưởng đích (`targetPlan`)**:
   - Kiểm tra đã có dòng `(productId, targetWorkshopId, targetYear, targetMonth)` hay chưa:
     - **Chưa có**: tạo mới `production_plans` với `plannedQuantity = transferQuantity`, `startDate = targetStartDate`, `endDate = targetEndDate`.
     - **Đã có**: cộng dồn `targetPlan.plannedQuantity += transferQuantity` (không gây lỗi trùng khóa `uq_product_plan_period`!).
   - **Rải ngay lịch chi tiết theo ngày cho xưởng đích** theo `distributionMode` (`EVEN` / `MAX_CAPACITY` / `RAMP_UP` — sửa lỗi bản cũ tạo xưởng mới nhưng `days` bị rỗng hoàn toàn!).
3. **Ghi Audit Log** cho cả `sourcePlan` và `targetPlan` với đầy đủ chi tiết chuyển giao.
4. **Phát sự kiện SSE** (`plans:transferred`) tới các client được phép xem xưởng nguồn và/hoặc xưởng đích (FE cập nhật cache qua TanStack Query, **tuyệt đối không gọi `window.location.reload()`**).

---

## 9. Chính Sách Xóa Kế Hoạch 2 Lớp (Bảo Vệ Lịch Sử Sản Xuất Xưởng)

Theo đúng nghiệp vụ đã chốt:
1. **Quyền thực hiện**: **Chỉ `SA` và `TPKH`** được phép xóa dòng kế hoạch (`NVKH` và các role khác nhận `403 Forbidden`).
2. **Trường hợp 1 — Dòng chưa có sản lượng thực tế (`totalActualQuantity === 0`)**:
   - FE hiện hộp thoại xác nhận tiêu chuẩn ("Bạn có chắc chắn muốn xóa kế hoạch này?").
   - Gọi `DELETE /production-plans/:id` $\Rightarrow$ BE ghi Audit snapshot $\Rightarrow$ xóa dòng (cascade xóa `production_plan_days`) $\Rightarrow$ trả `200 OK` / `204 No Content`.
3. **Trường hợp 2 — Dòng ĐÃ có sản lượng thực tế (`totalActualQuantity > 0`)**:
   - **Bước 1 (Kiểm tra / Cảnh báo)**:
     - Trên FE: dữ liệu dòng kế hoạch đã có `totalActualQuantity > 0` và `daysWithActualCount > 0`. Khi `SA`/`TPKH` bấm nút Xóa, FE bật ngay **Modal Cảnh báo Nguy hiểm (Destructive Warning Modal)** nêu rõ:
       - Tên sản phẩm, mã PO, tên xưởng, tháng/năm.
       - Tổng sản lượng thực tế đã ghi nhận (`totalActualQuantity` sản phẩm) trong `daysWithActualCount` ngày làm việc.
       - Cảnh báo nổi bật: **"Nếu tiếp tục xóa, toàn bộ dữ liệu lịch sử sản xuất xưởng của kế hoạch này sẽ bị mất vĩnh viễn. Bạn có đồng ý xóa không?"**
     - Trên BE (lớp bảo vệ độc lập chống gọi API nhầm hoặc dữ liệu trên FE bị cũ do xưởng vừa nhập thực tế 1 giây trước):
       - Nếu gọi `DELETE /production-plans/:id` **không có** `?force=true` mà trong DB đang có `SUM(actual_quantity) > 0` $\Rightarrow$ BE **từ chối với `409 Conflict`**, mã lỗi `PLAN_HAS_ACTUAL_PRODUCTION`, trả kèm thông tin `totalActualQuantity`, `daysWithActualCount`, `workshopName`, `productCode`.
       - Khi FE nhận `409 PLAN_HAS_ACTUAL_PRODUCTION` (trong trường hợp xưởng vừa nhập số sau khi FE load trang), FE tự động bật Modal Cảnh báo Nguy hiểm với số liệu mới nhất từ server!
   - **Bước 2 (Xác nhận đồng ý xóa)**:
     - Người dùng bấm nút **"Đồng ý xóa và chấp nhận mất dữ liệu"** $\Rightarrow$ FE gửi `DELETE /production-plans/:id?force=true`.
     - Trong 1 Transaction:
       1. BE chụp lại **full snapshot** (thông tin header + mảng các ngày có `actual_quantity > 0`) ghi vào bảng `audit_events` (`event_type = 'deleted'`, `metadata.hadActualProduction = true`, `metadata.deletedActualTotal = ...`).
       2. Xóa `production_plans` (cascade `production_plan_days`).
       3. Phát SSE `plans:deleted`.

---

## 10. Quy Tắc Nhập Sản Lượng Thực Tế (`actual_quantity`) & Quyền Theo Thời Gian

| Tác nhân | Phạm vi xưởng | Phạm vi ngày được nhập/sửa `actual_quantity` | Phạm vi sửa `planned_quantity` |
| :--- | :--- | :--- | :--- |
| **`SA` & `TPKH`** | Toàn bộ xưởng | Mọi ngày (quá khứ, hôm nay, kể cả điều chỉnh sai sót cũ) | Toàn quyền (mọi ngày, khóa/mở khóa, rải lại) |
| **`NVKH`** | **Chỉ các xưởng được phân công trong `user_workshops`** | - Nhập/sửa `actual_quantity` cho **ngày hôm nay và các ngày quá khứ** (trong tháng mở hoặc theo cấu hình cửa sổ cho phép; mặc định: được sửa `plan_date <= todayVN` để kịp chấm sản lượng cuối ca hoặc bù sáng hôm sau).<br>- **Không được nhập `actual_quantity` cho ngày tương lai** (`plan_date > todayVN` $\Rightarrow$ `400 FUTURE_ACTUAL_NOT_ALLOWED`). | **Không được sửa** `planned_quantity`, `startDate`, `endDate`, không được tạo/xóa/chuyển xưởng (`403 Forbidden`). |
| **Role chỉ xem khác** | Theo quyền `production_plans.view` (xem Tài liệu 02) | Chỉ xem | Chỉ xem |

> **Xử lý Legacy Bug #6 (xung đột FE/BE khi sửa ngày quá khứ):**  
> Quy tắc ngày quá khứ được chốt **1 nguồn duy nhất ở BE Policy** và trả về cờ `permissions` / `editableRules` cho FE hiển thị đồng nhất. Không còn tình trạng FE khóa ngày quá khứ trong khi BE cho sửa (hoặc ngược lại).

---

## 11. Bảng Đối Chiếu Khắc Phục Toàn Bộ 11 Lỗi Hệ Thống Cũ

| # | Lỗi xác minh ở hệ thống cũ (`be-demo` / `FE-Demo-First`) | Cách giải quyết chuẩn trong đặc tả mới |
| :-: | :--- | :--- |
| 1 | `workshopCode` vs `code` làm hỏng phân quyền xưởng | Dùng `workshop_id` (UUID) làm khóa chuẩn xuyên suốt bảng `user_workshops`, query filter và policy check. |
| 2 | `PlanCalculator.jsx` thiếu import `cn` & lỗi chính tả `"SẬM"` | Viết mới hoàn toàn bằng TypeScript strict (`FE-TAMI`), kiểm tra bằng `tsc --noEmit` + lint + unit test. |
| 3 | `calcEngine` bỏ qua `line.deadline` (chỉ nhận tham số nhưng không check) | Tách rõ kiểm tra `plan.endDate`, `product.deadline` và `po.deadline` trong cả BE `DynamicTargetEngineService` lẫn FE. |
| 4 | Cột "Ghi chú" trên bảng hiện nhầm `category` | Cột "Ghi chú" đọc đúng `plan.note`; `category` hiển thị thành badge/subtext riêng cạnh tên sản phẩm. |
| 5 | `UPDATE_PLAN_FULL` bỏ quên `startDate`/`endDate` | `PATCH /production-plans/:id` cập nhật đồng bộ `plannedQuantity`, `startDate`, `endDate`, `note`, `days` trong 1 transaction và kiểm tra `endDate >= startDate`. |
| 6 | Xung đột quy tắc sửa ngày quá khứ giữa FE và BE | Chốt quy tắc duy nhất theo Role tại `ProductionPlansPolicy` (Mục 10) và đồng bộ sang FE. |
| 7 | KPI cộng trùng `orderQuantity` khi 1 mã hàng chạy nhiều xưởng | Tách `totalUniqueOrderQuantity` (cộng theo unique `productId`) khỏi `totalPlannedQuantity` (cộng theo từng dòng kế hoạch). |
| 8 | Thiếu UI ổ khóa & thao tác mở khóa `isManualOverride` | Hiển thị icon ổ khóa trên từng ô ngày đã sửa tay + nút/menu mở khóa đơn lẻ & mở khóa hàng loạt. |
| 9 | Lệch tính Chủ nhật giữa múi giờ trình duyệt và server | Chuẩn hóa `plan_date` kiểu `DATE` (`YYYY-MM-DD`) và hàm tính thứ trong tuần thuần lịch ISO theo `Asia/Ho_Chi_Minh`. |
| 10 | `transferWorkshop` bỏ trống `days` ở xưởng mới + gọi `window.location.reload()` | Tự động rải `days` cho xưởng đích ngay trong transaction; FE cập nhật bằng TanStack Query invalidation + SSE. |
| 11 | Excel Import/Export giả lập & `monthlyWarning` không hiển thị | Dùng `exceljs` thật trên `erp-be` (kèm dry-run preview lỗi); luôn hiển thị banner `monthlyWarning` trên `DynamicAdjustPanel`. |
