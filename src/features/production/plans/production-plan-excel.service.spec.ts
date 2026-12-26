import { cellToOptionalInt } from './production-plan-excel.service';

describe('cellToOptionalInt', () => {
  it('parses integer numbers and rejects floats', () => {
    expect(cellToOptionalInt(1000)).toBe(1000);
    expect(cellToOptionalInt(0)).toBe(0);
    expect(Number.isNaN(cellToOptionalInt(1.234))).toBe(true);
    expect(Number.isNaN(cellToOptionalInt(12.5))).toBe(true);
  });

  it('parses Vietnamese and US thousand-grouped strings accurately', () => {
    expect(cellToOptionalInt('1000')).toBe(1000);
    expect(cellToOptionalInt('1.000')).toBe(1000);
    expect(cellToOptionalInt('1,000')).toBe(1000);
    expect(cellToOptionalInt('1.234.567')).toBe(1234567);
    expect(cellToOptionalInt('12,500')).toBe(12500);
  });

  it('rejects decimal strings and malformed thousand groups', () => {
    expect(Number.isNaN(cellToOptionalInt('1,5'))).toBe(true);
    expect(Number.isNaN(cellToOptionalInt('1.00'))).toBe(true);
    expect(Number.isNaN(cellToOptionalInt('1.234,567'))).toBe(true);
    expect(Number.isNaN(cellToOptionalInt('abc'))).toBe(true);
  });

  it('handles formula result objects and empty cells', () => {
    expect(cellToOptionalInt({ formula: 'SUM(A1:A2)', result: 500 })).toBe(500);
    expect(
      Number.isNaN(cellToOptionalInt({ formula: 'A1/2', result: 2.5 })),
    ).toBe(true);
    expect(cellToOptionalInt(null)).toBeNull();
    expect(cellToOptionalInt('')).toBeNull();
  });
});
