import { describe, expect, it } from 'vitest';
import type { Journey } from '../types';
import { absSeconds, fromAbsSeconds, pickShifted, shiftSearchStart } from './shiftPlan';

const j = (departSeconds: number, serviceDate?: string) =>
  ({ departSeconds, arrivalSeconds: departSeconds + 1800, serviceDate, legs: [{ mode: 'transit' }] }) as unknown as Journey;

describe('shiftPlan', () => {
  const base = absSeconds('2026-11-28', 10 * 3600);

  it('Earlier picks the last trip leaving before the shown one', () => {
    const list = [j(10 * 3600), j(9 * 3600 + 40 * 60), j(9 * 3600 + 50 * 60), j(10 * 3600 + 600)];
    expect(pickShifted(list, base, -1, '2026-11-28')).toBe(2);
  });

  it('Earlier finds nothing when only the same trip comes back', () => {
    expect(pickShifted([j(10 * 3600), j(10 * 3600 + 900)], base, -1, '2026-11-28')).toBe(-1);
  });

  it('Later picks the first trip leaving after the shown one', () => {
    const list = [j(10 * 3600 + 1200), j(10 * 3600), j(10 * 3600 + 300)];
    expect(pickShifted(list, base, 1, '2026-11-28')).toBe(2);
  });

  it('skips walk-only options', () => {
    const walk = { departSeconds: 10 * 3600 + 60, legs: [{ mode: 'walk' }] } as unknown as Journey;
    expect(pickShifted([walk, j(10 * 3600 + 700)], base, 1, '2026-11-28')).toBe(1);
  });

  it('compares across days using the service date', () => {
    const late = absSeconds('2026-11-28', 23 * 3600 + 50 * 60);
    const list = [j(5 * 3600, '2026-11-29')];
    expect(pickShifted(list, late, 1, '2026-11-28')).toBe(0);
    expect(pickShifted(list, late, -1, '2026-11-28')).toBe(-1);
  });

  it('search start crosses midnight with the date', () => {
    expect(fromAbsSeconds(shiftSearchStart(absSeconds('2026-11-29', 10 * 60), -1))).toEqual({
      date: '2026-11-28',
      time: '23:40',
    });
    expect(fromAbsSeconds(shiftSearchStart(absSeconds('2026-11-28', 23 * 3600 + 59 * 60 + 30), 1))).toEqual({
      date: '2026-11-29',
      time: '00:00',
    });
    expect(fromAbsSeconds(absSeconds('2026-11-28', 25 * 3600))).toEqual({ date: '2026-11-29', time: '01:00' });
  });
});
