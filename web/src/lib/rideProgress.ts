/**
 * Continuous ride progress for live navigation.
 *
 * The stop rail used to show a whole stop ("Now" on the last stop passed), so on a
 * long stretch between two stops the dot sat still for minutes. This module follows
 * the rider along the line's shape instead and reports a fractional stop position
 * (10.4 = 40% of the way from stop 10 to stop 11).
 *
 * Built to survive real GPS:
 *  - a fix is matched to the shape near where the rider already is, so a route that
 *    doubles back or loops over itself does not teleport the dot;
 *  - small backward wobble is ignored (the dot never creeps back), a real mistake is
 *    corrected once several fixes in a row agree;
 *  - a far forward leap needs a few agreeing fixes before it is believed;
 *  - fixes far from the route, imprecise fixes and GPS silence fall back to moving at
 *    the timetable's pace from the last known spot (the live delay is already in the
 *    leg's stop times), so the dot keeps moving in a tunnel or on a detour.
 *
 * Pure functions only; the caller keeps the state between ticks.
 */

import type { TransitLeg } from '../types';
import { transitLegPolyline } from './onboardDetect';

const M_PER_DEG_LAT = 111_320;

/** A bus within this distance before a stop counts as being at it (pulling in). */
export const AT_STOP_M = 40;
/** Base distance from the shape for a fix to count as on the route. */
const ON_ROUTE_BASE_M = 75;
const ON_ROUTE_MAX_M = 150;
/** Fixes less precise than this (cell-tower positioning) are not used. */
const MAX_ACCURACY_M = 150;
/** Fastest believable vehicle: ~160 km/h. */
const MAX_SPEED_MPS = 45;
/** Slack added to every plausibility check (GPS noise at both ends). */
const JUMP_SLACK_M = 80;
/** Backward movement up to this (plus the fix accuracy) is noise: hold still. */
const BACK_NOISE_M = 30;
/** No usable fix for this long: move at timetable pace. */
const STALE_MS = 8000;
/** A fix older than this is not "now". */
const FIX_MAX_AGE_MS = 10_000;
/** Agreeing fixes needed to believe a far forward leap. */
const JUMP_CONFIRM = 3;
/** Agreeing fixes (and time) needed to move the dot backward. */
const BACK_CONFIRM = 5;
const BACK_CONFIRM_MS = 8000;
/** Between two passes of the route, one behind the rider counts as this many times farther. */
const BEHIND_COST = 3;
/** How far around the current spot a fix is first looked for. */
const WINDOW_M = 250;

/** A leg prepared for tracking: its shape with distances, and where each stop sits on it. */
export interface RideTrack {
  line: [number, number][];
  /** Metres from the start of the shape to each vertex. */
  cum: number[];
  totalM: number;
  /** Metres along the shape of every intermediate stop, never decreasing. */
  stopAlong: number[];
}

/** One GPS reading. */
export interface RideFix {
  lat: number;
  lon: number;
  /** Epoch ms the reading was made. */
  at: number;
  accuracyM?: number | null;
}

interface Hit {
  distM: number;
  alongM: number;
}

function segLen(a: [number, number], b: [number, number]): number {
  const kx = M_PER_DEG_LAT * Math.cos((((a[0] + b[0]) / 2) * Math.PI) / 180);
  return Math.hypot((b[1] - a[1]) * kx, (b[0] - a[0]) * M_PER_DEG_LAT);
}

/**
 * Every place the shape comes locally closest to a point, looking only at the part
 * between `fromM` and `toM`. A route that drives a road out and back, or loops over
 * itself, yields one entry per pass.
 */
function passes(track: RideTrack, lat: number, lon: number, fromM = -Infinity, toM = Infinity): Hit[] {
  const { line, cum } = track;
  const kx = M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
  const hits: Hit[] = [];
  for (let i = 0; i < line.length - 1; i++) {
    const s0 = cum[i]!;
    const s1 = cum[i + 1]!;
    if (s1 < fromM || s0 > toM) continue;
    const ax = (line[i]![1] - lon) * kx;
    const ay = (line[i]![0] - lat) * M_PER_DEG_LAT;
    const bx = (line[i + 1]![1] - lon) * kx;
    const by = (line[i + 1]![0] - lat) * M_PER_DEG_LAT;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
    const len = s1 - s0;
    // Keep the point inside both the segment and the allowed stretch of the route.
    const tMin = len > 0 ? Math.max(0, (fromM - s0) / len) : 0;
    const tMax = len > 0 ? Math.min(1, (toM - s0) / len) : 1;
    t = Math.max(tMin, Math.min(tMax, t));
    hits.push({ distM: Math.hypot(ax + t * dx, ay + t * dy), alongM: s0 + t * len });
  }
  // Keep the bottom of each dip in distance (segments are in route order).
  const out: Hit[] = [];
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i]!;
    const before = i > 0 ? hits[i - 1]!.distM : Infinity;
    const after = i < hits.length - 1 ? hits[i + 1]!.distM : Infinity;
    if (h.distM > before || h.distM > after) continue;
    // Two segments meeting at the closest vertex report the same spot: keep one.
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev.alongM - h.alongM) < 1) continue;
    out.push(h);
  }
  return out;
}

/** Of the passes about as close as the closest one, the one nearest `preferM` along the route. */
function pickNear(hits: Hit[], preferM: number | null, earliest = false, slackM = 25): Hit | null {
  if (hits.length === 0) return null;
  const best = hits.reduce((a, b) => (b.distM < a.distM ? b : a));
  const near = hits.filter((h) => h.distM <= best.distM + slackM);
  if (earliest) return near.reduce((a, b) => (b.alongM < a.alongM ? b : a));
  if (preferM == null) return best;
  return near.reduce((a, b) => (Math.abs(b.alongM - preferM) < Math.abs(a.alongM - preferM) ? b : a));
}

/** A stop may sit on a pass this much farther than its closest one. */
const STOP_PASS_SLACK_M = 60;

/**
 * One pass per stop, never going back along the route, with the smallest total
 * distance from the stops to the shape (earlier passes win ties).
 */
function orderedStopAlong(options: (Hit[] | null)[]): (number | null)[] {
  const idx = options.map((o, i) => (o ? i : -1)).filter((i) => i >= 0);
  const out: (number | null)[] = options.map(() => null);
  if (idx.length === 0) return out;
  // cost[k][c]: best total for the first k+1 located stops with stop k on its pass c.
  const cost: number[][] = [];
  const from: number[][] = [];
  for (let k = 0; k < idx.length; k++) {
    const cur = options[idx[k]!]!;
    cost.push(cur.map(() => Infinity));
    from.push(cur.map(() => -1));
    for (let c = 0; c < cur.length; c++) {
      if (k === 0) {
        cost[0]![c] = cur[c]!.distM;
        continue;
      }
      const prev = options[idx[k - 1]!]!;
      for (let p = 0; p < prev.length; p++) {
        if (prev[p]!.alongM > cur[c]!.alongM + 1) continue;
        const total = cost[k - 1]![p]! + cur[c]!.distM;
        if (total < cost[k]![c]!) {
          cost[k]![c] = total;
          from[k]![c] = p;
        }
      }
    }
    if (cost[k]!.every((v) => !Number.isFinite(v))) {
      // No pass keeps the order (stop far from the shape): stay where the previous
      // stop is and carry on from the cheapest way to get there.
      const prev = options[idx[k - 1]!]!;
      let bp = 0;
      for (let p = 1; p < prev.length; p++) if (cost[k - 1]![p]! < cost[k - 1]![bp]!) bp = p;
      options[idx[k]!] = [{ distM: 0, alongM: prev[bp]!.alongM }];
      cost[k] = [cost[k - 1]![bp]!];
      from[k] = [bp];
    }
  }
  let c = 0;
  const lastCost = cost[idx.length - 1]!;
  for (let i = 1; i < lastCost.length; i++) if (lastCost[i]! < lastCost[c]!) c = i;
  for (let k = idx.length - 1; k >= 0; k--) {
    out[idx[k]!] = options[idx[k]!]![c]!.alongM;
    c = from[k]![c]!;
  }
  return out;
}

const geometryCache = new WeakMap<object, { key: string; track: RideTrack }>();

/** Prepare a leg for tracking. Null when it has no usable shape or stops. */
export function buildRideTrack(leg: TransitLeg): RideTrack | null {
  const stops = leg.intermediateStops ?? [];
  if (stops.length < 2) return null;
  const cacheOn: object = leg.geometry ?? stops;
  const key = `${stops.length}:${stops[0]!.id}:${stops[stops.length - 1]!.id}`;
  const cached = geometryCache.get(cacheOn);
  if (cached && cached.key === key) return cached.track;

  // A shape with fewer points than stops (rail legs come as one straight segment) says
  // less than the stops themselves: run the line through the stops instead.
  const located = stops.filter((s) => s.lat != null && s.lon != null && Number.isFinite(s.lat) && Number.isFinite(s.lon));
  const line =
    leg.geometry && leg.geometry.length < located.length && located.length >= 2
      ? located.map((s): [number, number] => [s.lat!, s.lon!])
      : transitLegPolyline(leg);
  if (line.length < 2) return null;
  const cum: number[] = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1]! + segLen(line[i - 1]!, line[i]!));
  const totalM = cum[cum.length - 1]!;
  if (!(totalM > 0)) return null;
  const track: RideTrack = { line, cum, totalM, stopAlong: [] };

  // Stops are in ride order. Where the route passes the same street twice (out and
  // back, a loop that ends where it began) a stop is close to more than one pass, so
  // pick for all stops together the passes that keep the order and lie closest.
  const options: (Hit[] | null)[] = stops.map((s, i) => {
    let lat = s.lat;
    let lon = s.lon;
    if (i === 0 && (lat == null || lon == null)) ({ lat, lon } = leg.from);
    if (i === stops.length - 1 && (lat == null || lon == null)) ({ lat, lon } = leg.to);
    if (lat == null || lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const all = passes(track, lat, lon);
    if (all.length === 0) return null;
    const best = all.reduce((a, b) => (b.distM < a.distM ? b : a));
    return all
      .filter((h) => h.distM <= best.distM + STOP_PASS_SLACK_M)
      .sort((a, b) => a.distM - b.distM)
      .slice(0, 8)
      .sort((a, b) => a.alongM - b.alongM);
  });
  const along: (number | null)[] = orderedStopAlong(options);
  // Stops without coordinates sit evenly between their neighbours.
  if (along[0] == null) along[0] = 0;
  if (along[along.length - 1] == null) along[along.length - 1] = totalM;
  for (let i = 1; i < along.length - 1; i++) {
    if (along[i] != null) continue;
    let j = i;
    while (along[j] == null) j++;
    const a0 = along[i - 1]!;
    const a1 = along[j]!;
    for (let k = i; k < j; k++) along[k] = a0 + ((a1 - a0) * (k - i + 1)) / (j - i + 1);
    i = j;
  }
  track.stopAlong = along as number[];
  geometryCache.set(cacheOn, { key, track });
  return track;
}

/** Where a distance along the shape falls on the stop list. */
export interface RideStopPosition {
  /** Fractional stop index: 10.4 = 40% of the way from stop 10 to stop 11. */
  pos: number;
  /** Stop the rider is at / has just passed (a bus pulling in counts as at the stop). */
  cursor: number;
  /** True while standing at / pulling into / just leaving stop `cursor`. */
  atStop: boolean;
  /** 0–1 of the ride by distance. */
  fraction: number;
}

export function rideStopPosition(track: RideTrack, alongM: number): RideStopPosition {
  const a = track.stopAlong;
  const last = a.length - 1;
  const first = a[0]!;
  const end = a[last]!;
  const x = Math.max(first, Math.min(end, alongM));
  let seg = 0;
  while (seg < last - 1 && a[seg + 1]! <= x) seg++;
  const span = a[seg + 1]! - a[seg]!;
  const pos = x >= end ? last : seg + (span > 0 ? (x - a[seg]!) / span : 0);
  let cursor = 0;
  for (let i = 0; i <= last; i++) if (a[i]! <= x + AT_STOP_M) cursor = i;
  const atStop = cursor === last || Math.abs(x - a[cursor]!) <= AT_STOP_M;
  return {
    pos,
    cursor,
    atStop,
    fraction: end > first ? (x - first) / (end - first) : 0,
  };
}

// ── Timetable along the shape ────────────────────────────────────────────────

/** Arrival / departure seconds per stop, forced to never run backward. */
function stopTimes(leg: TransitLeg): { arr: number[]; dep: number[] } {
  const arr: number[] = [];
  const dep: number[] = [];
  let t = -Infinity;
  for (const s of leg.intermediateStops) {
    const a = Math.max(t, Number.isFinite(s.arrival) ? s.arrival : t);
    const d = Math.max(a, Number.isFinite(s.departure) ? s.departure : a);
    arr.push(a);
    dep.push(d);
    t = d;
  }
  if (arr.length > 0 && !Number.isFinite(arr[0]!)) {
    arr[0] = leg.departure;
    dep[0] = Math.max(leg.departure, Number.isFinite(dep[0]!) ? dep[0]! : leg.departure);
  }
  return { arr, dep };
}

/** Metres along the shape where the timetable puts the bus at `sec`. */
export function timetableAlong(track: RideTrack, leg: TransitLeg, sec: number): number {
  const { arr, dep } = stopTimes(leg);
  const a = track.stopAlong;
  const last = a.length - 1;
  if (sec <= dep[0]!) return a[0]!;
  for (let i = 0; i < last; i++) {
    if (sec <= arr[i + 1]!) {
      const span = arr[i + 1]! - dep[i]!;
      const f = span > 0 ? (sec - dep[i]!) / span : 1;
      return a[i]! + (a[i + 1]! - a[i]!) * Math.max(0, Math.min(1, f));
    }
    if (sec <= dep[i + 1]!) return a[i + 1]!;
  }
  return a[last]!;
}

/** Timetable second at which the bus is `alongM` along the shape. */
export function timetableSecAt(track: RideTrack, leg: TransitLeg, alongM: number): number {
  const { arr, dep } = stopTimes(leg);
  const a = track.stopAlong;
  const last = a.length - 1;
  if (alongM <= a[0]!) return dep[0]!;
  for (let i = 0; i < last; i++) {
    if (alongM < a[i + 1]!) {
      const span = a[i + 1]! - a[i]!;
      const f = span > 0 ? (alongM - a[i]!) / span : 1;
      return dep[i]! + (arr[i + 1]! - dep[i]!) * f;
    }
  }
  return arr[last]!;
}

// ── Tracker ──────────────────────────────────────────────────────────────────

interface Candidate {
  alongM: number;
  at: number;
  since: number;
  count: number;
}

export interface RideTrackerState {
  /** Best estimate of the rider's distance along the shape. */
  alongM: number;
  /** Where the estimate comes from right now. */
  source: 'gps' | 'timetable';
  /** Time (ms) of the last fix that was on the route, or null if none yet. */
  fixAt: number | null;
  /** `at` of the last fix looked at, so one reading is not counted twice. */
  seenAt: number;
  /** Rider's timetable second minus the clock at the last on-route fix (how late the bus runs). */
  offsetSec: number;
  /** A far forward leap waiting for more fixes to agree. */
  ahead: Candidate | null;
  /** A position behind the dot waiting for more fixes to agree. */
  behind: Candidate | null;
}

function agrees(c: Candidate, alongM: number, at: number): boolean {
  const dt = Math.max(0, (at - c.at) / 1000);
  return Math.abs(alongM - c.alongM) <= MAX_SPEED_MPS * dt + JUMP_SLACK_M;
}

/**
 * Advance the tracker by one tick.
 *
 * @param prev   state from the previous tick (null to start)
 * @param fix    latest GPS reading, or null
 * @param nowMs  epoch ms
 * @param nowSec seconds of day on the journey's clock (same clock as the leg's stop times)
 */
export function stepRideTracker(
  prev: RideTrackerState | null,
  track: RideTrack,
  leg: TransitLeg,
  fix: RideFix | null,
  nowMs: number,
  nowSec: number,
): RideTrackerState {
  let s: RideTrackerState =
    prev ??
    ({
      alongM: timetableAlong(track, leg, nowSec),
      source: 'timetable',
      fixAt: null,
      seenAt: 0,
      offsetSec: 0,
      ahead: null,
      behind: null,
    } satisfies RideTrackerState);

  const fresh =
    fix != null &&
    fix.at > s.seenAt &&
    nowMs - fix.at <= FIX_MAX_AGE_MS &&
    (fix.accuracyM == null || fix.accuracyM <= MAX_ACCURACY_M);

  if (fresh && fix) {
    s = { ...s, seenAt: fix.at };
    const acc = Math.max(0, fix.accuracyM ?? 0);
    const tol = Math.min(ON_ROUTE_MAX_M, Math.max(ON_ROUTE_BASE_M, 50 + acc));
    const anchored = s.fixAt != null;
    const dt = anchored ? Math.max(0, (fix.at - s.fixAt!) / 1000) : 0;

    // Look near the current spot first; only then anywhere on the route. Where the
    // route passes the same place twice, a pass ahead of the rider wins over one as far
    // behind: buses do not reverse, so "behind" there is usually the road's other
    // direction (unless it is much nearer along the route).
    const choose = (hits: Hit[]): Hit | null => {
      const ok = hits.filter((h) => h.distM <= tol);
      if (!anchored) {
        // First fix. Standing at the boarding stop means the ride is starting, even
        // where the route comes back past that stop later; otherwise take the pass
        // the timetable expects.
        const first = track.stopAlong[0]!;
        const atBoard = pickNear(ok.filter((h) => Math.abs(h.alongM - first) <= 150), first);
        const best = pickNear(ok, s.alongM);
        return atBoard && best && atBoard.distM <= best.distM + 25 ? atBoard : best;
      }
      if (ok.length === 0) return null;
      const best = ok.reduce((a, b) => (b.distM < a.distM ? b : a));
      const cost = (h: Hit) => {
        const d = h.alongM - s.alongM;
        return d >= -(BACK_NOISE_M + acc) ? Math.abs(d) : -d * BEHIND_COST;
      };
      return ok
        .filter((h) => h.distM <= best.distM + 25)
        .reduce((a, b) => (cost(b) < cost(a) ? b : a));
    };
    let hit: Hit | null = null;
    if (anchored) {
      hit = choose(
        passes(track, fix.lat, fix.lon, s.alongM - WINDOW_M, s.alongM + MAX_SPEED_MPS * dt + WINDOW_M),
      );
    }
    if (!hit) hit = choose(passes(track, fix.lat, fix.lon));

    if (hit) {
      const c = hit.alongM;
      const delta = c - s.alongM;
      const accept = (): RideTrackerState => ({
        ...s,
        alongM: c,
        source: 'gps',
        fixAt: fix.at,
        offsetSec: timetableSecAt(track, leg, c) - nowSec,
        ahead: null,
        behind: null,
      });
      const hold = (extra: Partial<RideTrackerState>): RideTrackerState => ({
        ...s,
        source: 'gps',
        fixAt: fix.at,
        offsetSec: timetableSecAt(track, leg, s.alongM) - nowSec,
        ...extra,
      });

      if (!anchored || s.source === 'timetable') {
        // GPS beats a timetable guess in either direction.
        s = accept();
      } else if (delta >= 0) {
        if (delta <= MAX_SPEED_MPS * dt + JUMP_SLACK_M) {
          s = accept();
        } else {
          const ahead: Candidate =
            s.ahead && agrees(s.ahead, c, fix.at)
              ? { alongM: c, at: fix.at, since: s.ahead.since, count: s.ahead.count + 1 }
              : { alongM: c, at: fix.at, since: fix.at, count: 1 };
          s = ahead.count >= JUMP_CONFIRM ? accept() : hold({ ahead, behind: null });
        }
      } else if (delta >= -(BACK_NOISE_M + acc)) {
        s = hold({ ahead: null, behind: null });
      } else {
        const behind: Candidate =
          s.behind && agrees(s.behind, c, fix.at)
            ? { alongM: c, at: fix.at, since: s.behind.since, count: s.behind.count + 1 }
            : { alongM: c, at: fix.at, since: fix.at, count: 1 };
        s =
          behind.count >= BACK_CONFIRM && fix.at - behind.since >= BACK_CONFIRM_MS
            ? accept()
            : hold({ behind, ahead: null });
      }
    }
  }

  // No usable fix lately (GPS off, tunnel, detour): keep the bus's pace from the
  // timetable, starting from how late it was running when last seen.
  if (s.fixAt == null || nowMs - s.fixAt > STALE_MS) {
    const guess = timetableAlong(track, leg, nowSec + s.offsetSec);
    s = {
      ...s,
      source: 'timetable',
      alongM: s.fixAt == null ? guess : Math.max(s.alongM, guess),
      ahead: null,
      behind: null,
    };
  }

  return s;
}
