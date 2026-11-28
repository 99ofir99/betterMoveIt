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

import type { Journey, LatLon, PlanResponse } from '../types';

export type ShiftDir = -1 | 1;

/** Look-back windows for Earlier, widened when nothing leaves in the smaller one. */
export const EARLIER_WINDOWS_MIN = [45, 120, 240, 480] as const;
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
  // Compare whole minutes, as the strip shows them: a similar line leaving 20 s
  // apart would otherwise count as "later" while the times on screen stay the same.
  const baseMin = Math.floor(baseAbs / 60);
  let best = -1;
  let bestAbs = 0;
  journeys.forEach((j, i) => {
    if (!j.legs.some((l) => l.mode === 'transit')) return;
    const abs = Math.floor(journeyDepartAbs(j, fallbackDate) / 60) * 60;
    const min = abs / 60;
    if (dir > 0 ? min <= baseMin : min >= baseMin) return;
    if (best < 0 || (dir > 0 ? abs < bestAbs : abs > bestAbs)) {
      best = i;
      bestAbs = abs;
    }
  });
  return best;
}

export interface ShiftFound {
  /** Every journey of the search that found it (becomes the results list). */
  journeys: Journey[];
  /** The trip to show, or null when nothing leaves before / after within reach. */
  pick: Journey | null;
  /** The search that produced `journeys`, for the "Depart at" label. */
  leaveAt: string;
  leaveDate: string;
  reason?: string;
}

export interface FindShiftedArgs {
  from: LatLon;
  to: LatLon;
  baseAbs: number;
  dir: ShiftDir;
  plan: (at: { date: string; time: string }, signal: AbortSignal) => Promise<PlanResponse>;
  prepare: (res: PlanResponse) => Journey[];
  /** Ranking / transport filters of the results list; the pick must be a listed trip. */
  rank: (journeys: Journey[]) => Journey[];
  signal: AbortSignal;
}

/**
 * Search until a trip strictly before / after `baseAbs` turns up, widening the
 * window each time (see EARLIER_WINDOWS_MIN / LATER_STEPS_MIN).
 */
export async function findShifted(a: FindShiftedArgs): Promise<ShiftFound> {
  let last: ShiftFound | null = null;
  for (let attempt = 0; attempt < shiftAttempts(a.dir); attempt++) {
    const { date, time } = fromAbsSeconds(shiftSearchStart(a.baseAbs, a.dir, attempt));
    const res = await a.plan({ date: date.replace(/-/g, ''), time: `${time}:00` }, a.signal);
    const journeys = a.prepare(res);
    const ranked = a.rank(journeys);
    const idx = pickShifted(ranked, a.baseAbs, a.dir, date);
    last = { journeys, pick: idx >= 0 ? ranked[idx] : null, leaveAt: time, leaveDate: date, reason: res.reason };
    if (last.pick) return last;
  }
  return last!;
}
