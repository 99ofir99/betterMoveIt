import { describe, expect, it } from 'vitest';
import { computeBestTimeBars } from './bestTime';
import { israelClock } from './format';
import type { Journey } from '../types';

function journey(departSeconds: number, durationSec: number, serviceDate?: string): Journey {
  return { departSeconds, arriveSeconds: departSeconds + durationSec, durationSec, legs: [], serviceDate } as unknown as Journey;
}

function isoPlusDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

describe('computeBestTimeBars', () => {
  it('marks the shortest trip as best', () => {
    const bars = computeBestTimeBars([journey(8 * 3600, 1800), journey(8 * 3600 + 600, 1200)]);
    expect(bars.map((b) => b.isBest)).toEqual([false, true]);
  });

  it('tags next-morning departures with their day (late-night search)', () => {
    const tomorrow = isoPlusDays(israelClock().isoDate, 1);
    const bars = computeBestTimeBars([journey(5 * 3600 + 180, 2580, tomorrow), journey(6 * 3600, 3000, tomorrow)]);
    expect(bars.every((b) => b.day.length > 0)).toBe(true);
    expect(new Set(bars.map((b) => b.day)).size).toBe(1);
  });
});
