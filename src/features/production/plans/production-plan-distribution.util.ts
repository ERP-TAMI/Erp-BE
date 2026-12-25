import { listWorkingDaysInRange } from './production-plan-date.util';
import type { DistributionMode } from './production-plan.types';

export type DistributedDayEntry = {
  planDate: string;
  plannedQuantity: number;
};

/**
 * Phân bổ `totalQuantity` vào danh sách ngày làm việc `workingDates` theo 3 chế độ chuẩn:
 * - EVEN: chia đều, phần dư cộng vào các ngày đầu.
 * - MAX_CAPACITY: lấp đầy tối đa `dailyCapacityLimit` mỗi ngày tuần tự từ đầu.
 * - RAMP_UP: trọng số khởi động ngày 1 = 0.5, ngày 2 = 0.75, từ ngày 3 = 1.0.
 */
export function distributeQuantityAcrossDates(
  totalQuantity: number,
  workingDates: string[],
  mode: DistributionMode = 'EVEN',
  dailyCapacityLimit?: number,
): { days: DistributedDayEntry[]; unallocatedQuantity: number } {
  if (totalQuantity <= 0 || workingDates.length === 0) {
    return {
      days: workingDates.map((planDate) => ({ planDate, plannedQuantity: 0 })),
      unallocatedQuantity: Math.max(0, totalQuantity),
    };
  }

  if (mode === 'MAX_CAPACITY') {
    const cap = Math.max(1, Math.floor(dailyCapacityLimit ?? totalQuantity));
    let remaining = totalQuantity;
    const days = workingDates.map((planDate) => {
      const qty = Math.min(remaining, cap);
      remaining -= qty;
      return { planDate, plannedQuantity: qty };
    });
    return { days, unallocatedQuantity: remaining };
  }

  if (mode === 'RAMP_UP') {
    const weights = workingDates.map((_, index) =>
      index === 0 ? 0.5 : index === 1 ? 0.75 : 1.0,
    );
    const weightSum = weights.reduce((acc, w) => acc + w, 0);
    const raw = weights.map((w, index) => {
      const exact = (totalQuantity * w) / weightSum;
      return {
        index,
        weight: w,
        floor: Math.floor(exact),
        fraction: exact - Math.floor(exact),
      };
    });
    let allocated = raw.reduce((acc, item) => acc + item.floor, 0);
    let remainder = totalQuantity - allocated;

    // Ưu tiên cộng phần dư cho các ngày có trọng số cao hơn / phần thập phân lớn hơn
    const orderForRemainder = [...raw].sort((a, b) => {
      if (b.weight !== a.weight) return b.weight - a.weight;
      if (b.fraction !== a.fraction) return b.fraction - a.fraction;
      return a.index - b.index;
    });

    for (const entry of orderForRemainder) {
      if (remainder <= 0) break;
      entry.floor += 1;
      allocated += 1;
      remainder -= 1;
    }

    const days = raw.map((entry, idx) => ({
      planDate: workingDates[idx],
      plannedQuantity: entry.floor,
    }));
    return {
      days,
      unallocatedQuantity: Math.max(0, totalQuantity - allocated),
    };
  }

  // Mặc định EVEN
  const base = Math.floor(totalQuantity / workingDates.length);
  const rem = totalQuantity % workingDates.length;
  const days = workingDates.map((planDate, idx) => ({
    planDate,
    plannedQuantity: base + (idx < rem ? 1 : 0),
  }));
  return { days, unallocatedQuantity: 0 };
}

export function generateDistributedDaysInRange(
  totalQuantity: number,
  startDate: string,
  endDate: string,
  mode: DistributionMode = 'EVEN',
  dailyCapacityLimit?: number,
  includeSundays = false,
): { days: DistributedDayEntry[]; unallocatedQuantity: number } {
  const workingDates = listWorkingDaysInRange(
    startDate,
    endDate,
    includeSundays,
  );
  return distributeQuantityAcrossDates(
    totalQuantity,
    workingDates,
    mode,
    dailyCapacityLimit,
  );
}
