import type {
  PlanPeriodDescriptor,
  PlanViewMode,
} from './production-plan.types';

const VIETNAM_TIMEZONE = 'Asia/Ho_Chi_Minh';
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Trả về ngày hiện tại theo múi giờ Việt Nam (Asia/Ho_Chi_Minh) dạng YYYY-MM-DD. */
export function getTodayVN(now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: VIETNAM_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(now);
}

/** Chuẩn hóa giá trị cột DATE từ TypeORM/pg về chuỗi YYYY-MM-DD không lệch múi giờ. */
export function toIsoDateString(
  value: string | Date | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (ISO_DATE_RE.test(trimmed)) return trimmed;
    const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return null;
    return getTodayVN(parsed);
  }
  if (Number.isNaN(value.getTime())) return null;
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function isValidIsoDate(isoDate: string): boolean {
  if (!ISO_DATE_RE.test(isoDate)) return false;
  const [y, m, d] = isoDate.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const check = new Date(Date.UTC(y, m - 1, d));
  return (
    check.getUTCFullYear() === y &&
    check.getUTCMonth() + 1 === m &&
    check.getUTCDate() === d
  );
}

export function formatIsoDate(
  year: number,
  month: number,
  day: number,
): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function getDaysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function parseIsoDateParts(isoDate: string): {
  year: number;
  month: number;
  day: number;
} {
  const [year, month, day] = isoDate.split('-').map(Number);
  return { year, month, day };
}

/** Thứ trong tuần theo lịch thuần ISO: 0 = Chủ nhật, 1 = Thứ 2, ..., 6 = Thứ 7. */
export function getDayOfWeek(isoDate: string): number {
  const { year, month, day } = parseIsoDateParts(isoDate);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

export function isSunday(isoDate: string): boolean {
  return getDayOfWeek(isoDate) === 0;
}

export function isWorkingDay(isoDate: string, includeSundays = false): boolean {
  return includeSundays || !isSunday(isoDate);
}

export function addCalendarDays(isoDate: string, deltaDays: number): string {
  const { year, month, day } = parseIsoDateParts(isoDate);
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return formatIsoDate(
    dt.getUTCFullYear(),
    dt.getUTCMonth() + 1,
    dt.getUTCDate(),
  );
}

export function isDateInYearMonth(
  isoDate: string,
  year: number,
  month: number,
): boolean {
  if (!isValidIsoDate(isoDate)) return false;
  const parts = parseIsoDateParts(isoDate);
  return parts.year === year && parts.month === month;
}

export function getMonthStartDate(year: number, month: number): string {
  return formatIsoDate(year, month, 1);
}

export function getMonthEndDate(year: number, month: number): string {
  return formatIsoDate(year, month, getDaysInMonth(year, month));
}

export function getLastWorkingDayOfMonth(
  year: number,
  month: number,
  includeSundays = false,
): string {
  let day = getDaysInMonth(year, month);
  while (day > 1) {
    const iso = formatIsoDate(year, month, day);
    if (isWorkingDay(iso, includeSundays)) return iso;
    day -= 1;
  }
  return formatIsoDate(year, month, 1);
}

export function getNextYearMonth(
  year: number,
  month: number,
  step = 1,
): { year: number; month: number } {
  const totalMonths = year * 12 + (month - 1) + step;
  const nextYear = Math.floor(totalMonths / 12);
  const nextMonth = (totalMonths % 12) + 1;
  return { year: nextYear, month: nextMonth };
}

export function listWorkingDaysInRange(
  startDate: string,
  endDate: string,
  includeSundays = false,
): string[] {
  if (startDate > endDate) return [];
  const result: string[] = [];
  let cursor = startDate;
  while (cursor <= endDate) {
    if (isWorkingDay(cursor, includeSundays)) {
      result.push(cursor);
    }
    cursor = addCalendarDays(cursor, 1);
  }
  return result;
}

export function countWorkingDaysInRange(
  startDate: string,
  endDate: string,
  includeSundays = false,
): number {
  return listWorkingDaysInRange(startDate, endDate, includeSundays).length;
}

/**
 * Tìm ngày hoàn thành khi cần `workingDaysNeeded` ngày làm việc kể từ `startDate` (bao gồm `startDate` nếu là ngày làm việc).
 */
export function advanceWorkingDays(
  startDate: string,
  workingDaysNeeded: number,
  includeSundays = false,
): string {
  if (workingDaysNeeded <= 0) return startDate;
  let cursor = startDate;
  let counted = 0;
  let safety = 0;
  while (counted < workingDaysNeeded && safety < 2000) {
    if (isWorkingDay(cursor, includeSundays)) {
      counted += 1;
      if (counted === workingDaysNeeded) return cursor;
    }
    cursor = addCalendarDays(cursor, 1);
    safety += 1;
  }
  return cursor;
}

export function computePeriods(
  viewMode: PlanViewMode,
  year: number,
  month: number,
): PlanPeriodDescriptor[] {
  if (viewMode === '12m') {
    return Array.from({ length: 12 }, (_, idx) => {
      const m = idx + 1;
      return { year, month: m, daysInMonth: getDaysInMonth(year, m) };
    });
  }
  if (viewMode === 'quarter') {
    const qStart = Math.floor((month - 1) / 3) * 3 + 1;
    return [0, 1, 2].map((offset) => {
      const m = qStart + offset;
      return { year, month: m, daysInMonth: getDaysInMonth(year, m) };
    });
  }
  if (viewMode === '3m') {
    // 3 tháng quanh tháng hiện tại: [T-1, T, T+1] (tự động xử lý vắt năm)
    return [-1, 0, 1].map((offset) => {
      const target = getNextYearMonth(year, month, offset);
      return {
        year: target.year,
        month: target.month,
        daysInMonth: getDaysInMonth(target.year, target.month),
      };
    });
  }
  return [{ year, month, daysInMonth: getDaysInMonth(year, month) }];
}

export function compareIsoDates(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
