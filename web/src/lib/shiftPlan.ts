/**
 * Earlier / Later on a trip (Moovit's strip under the route summary).
 *
 * The planner only answers "leave at T": it returns the first trips from T on.
 * "Later" therefore searches a minute after the shown trip and picks the first
 * one that leaves after it. "Earlier" has to search *before* the shown trip and
 * pick the last one that still leaves before it; searching 20 minutes back used
 * to return the same trip again (it was the best one from there too), so the
 * button looked dead.
 *
 * Times are handled as absolute seconds (day number × 86400 + seconds) so a
 * shift across midnight moves the date as well.
 */

import type { Journey } from '../types';

export type ShiftDir = -1 | 1;

/** Look-back windows for Earlier, widened when nothing leaves in the smaller one. */
export const EARLIER_WINDOWS_MIN = [30, 60, 120, 240, 480] as const;
/**
 * Look-ahead for Later: a minute after the shown trip, then further on when the
 * planner only offers walking there (night, Shabbat), so a press reaches the
 * first morning bus instead of creeping on a minute at a time.
 */
export const LATER_STEPS_MIN = [1, 30, 60, 120, 240, 360] as const;

/** How many searches one Earlier / Later press may make. */
export function shiftAttempts(dir: ShiftDir): number {
  return dir > 0 ? LATER_STEPS_MIN.length : EARLIER_WINDOWS_MIN.length;
}

const DAY = 86400;

/** Days since 1970-01-01 for an ISO date (YYYY-MM-DD). */
export function isoDayNumber(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round(Date.UTC(y, (m || 1) - 1, d || 1) / (DAY * 1000));
}

export function absSeconds(isoDate: string, seconds: number): number {
  return isoDayNumber(isoDate) * DAY + seconds;
}

/** True when the list has a trip to page through (not only walking). */
export function hasTransitJourney(journeys: readonly Journey[]): boolean {
  return journeys.some((j) => j.legs.some((l) => l.mode === 'transit'));
}

/** Absolute seconds → the planner's date (YYYY-MM-DD) and HH:MM. */
export function fromAbsSeconds(abs: number): { date: string; time: string } {
  const day = Math.floor(abs / DAY);
  const sec = abs - day * DAY;
  const dt = new Date(day * DAY * 1000);
  const date = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return { date, time: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` };
}

/** Where to search for the next Earlier / Later page. */
export function shiftSearchStart(baseAbs: number, dir: ShiftDir, attempt = 0): number {
  const steps = dir > 0 ? LATER_STEPS_MIN : EARLIER_WINDOWS_MIN;
  return baseAbs + dir * steps[Math.min(attempt, steps.length - 1)] * 60;
}

export function journeyDepartAbs(j: Journey, fallbackDate: string): number {
  return absSeconds(j.serviceDate ?? fallbackDate, j.departSeconds);
}

/**
 * Index of the trip to show after a shift: for Later the first one leaving after
 * `baseAbs`, for Earlier the last one leaving before it. -1 when none qualifies.
 * Walk-only options are skipped: they leave "whenever", so they are no page.
 */
export function pickShifted(
  journeys: Journey[],
  baseAbs: number,
  dir: ShiftDir,
  fallbackDate: string
): number {
  let best = -1;
  let bestAbs = 0;
  journeys.forEach((j, i) => {
    if (!j.legs.some((l) => l.mode === 'transit')) return;
    const abs = journeyDepartAbs(j, fallbackDate);
    if (dir > 0 ? abs <= baseAbs : abs >= baseAbs) return;
    if (best < 0 || (dir > 0 ? abs < bestAbs : abs > bestAbs)) {
      best = i;
      bestAbs = abs;
    }
  });
  return best;
}
