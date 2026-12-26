import {
  distributeQuantityAcrossDates,
  generateDistributedDaysInRange,
} from './production-plan-distribution.util';
import {
  advanceWorkingDays,
  computePeriods,
  isSunday,
} from './production-plan-date.util';

describe('Dynamic Distribution & Calendar Utilities', () => {
  it('skips Sundays when listing and distributing working days', () => {
    // 2026-04-12 là Chủ nhật
    expect(isSunday('2026-04-12')).toBe(true);
    expect(isSunday('2026-04-13')).toBe(false);

    const res = generateDistributedDaysInRange(
      100,
      '2026-04-11',
      '2026-04-14',
      'EVEN',
    );
    expect(res.days.map((d) => d.planDate)).toEqual([
      '2026-04-11',
      '2026-04-13',
      '2026-04-14',
    ]);
    expect(res.days.map((d) => d.plannedQuantity)).toEqual([34, 33, 33]);
    expect(res.unallocatedQuantity).toBe(0);
  });

  it('respects MAX_CAPACITY and reports unallocated overflow accurately', () => {
    const res = distributeQuantityAcrossDates(
      250,
      ['2026-04-06', '2026-04-07', '2026-04-08'],
      'MAX_CAPACITY',
      80,
    );
    expect(res.days.map((d) => d.plannedQuantity)).toEqual([80, 80, 80]);
    expect(res.unallocatedQuantity).toBe(10);
  });

  it('applies RAMP_UP weights (0.5 / 0.75 / 1.0) without losing any remainder', () => {
    const res = distributeQuantityAcrossDates(
      100,
      ['2026-04-06', '2026-04-07', '2026-04-08', '2026-04-09'],
      'RAMP_UP',
    );
    const sum = res.days.reduce((s, d) => s + d.plannedQuantity, 0);
    expect(sum).toBe(100);
    expect(res.days[0].plannedQuantity).toBeLessThan(
      res.days[1].plannedQuantity,
    );
    expect(res.days[1].plannedQuantity).toBeLessThan(
      res.days[2].plannedQuantity,
    );
  });

  it('computes rolling 3m periods centered on anchor month across year boundaries', () => {
    // Tháng 12/2026 -> [T11/2026, T12/2026, T01/2027]
    expect(computePeriods('3m', 2026, 12)).toEqual([
      { year: 2026, month: 11, daysInMonth: 30 },
      { year: 2026, month: 12, daysInMonth: 31 },
      { year: 2027, month: 1, daysInMonth: 31 },
    ]);
    // Tháng 01/2027 -> [T12/2026, T01/2027, T02/2027]
    expect(computePeriods('3m', 2027, 1)).toEqual([
      { year: 2026, month: 12, daysInMonth: 31 },
      { year: 2027, month: 1, daysInMonth: 31 },
      { year: 2027, month: 2, daysInMonth: 28 },
    ]);
  });

  it('computes quarter periods for Q1..Q4 accurately', () => {
    expect(computePeriods('quarter', 2026, 2).map((p) => p.month)).toEqual([
      1, 2, 3,
    ]);
    expect(computePeriods('quarter', 2026, 5).map((p) => p.month)).toEqual([
      4, 5, 6,
    ]);
    expect(computePeriods('quarter', 2026, 9).map((p) => p.month)).toEqual([
      7, 8, 9,
    ]);
    expect(computePeriods('quarter', 2026, 12).map((p) => p.month)).toEqual([
      10, 11, 12,
    ]);
  });

  it('computes 12m periods for full year', () => {
    const periods = computePeriods('12m', 2026, 12);
    expect(periods).toHaveLength(12);
    expect(periods[0]).toEqual({ year: 2026, month: 1, daysInMonth: 31 });
    expect(periods[11]).toEqual({ year: 2026, month: 12, daysInMonth: 31 });
  });

  it('advances working days accurately across Sundays', () => {
    // Từ thứ 7 2026-04-11 cần 3 ngày làm việc -> 11 (1), bỏ CN 12, 13 (2), 14 (3)
    expect(advanceWorkingDays('2026-04-11', 3, false)).toBe('2026-04-14');
  });
});
