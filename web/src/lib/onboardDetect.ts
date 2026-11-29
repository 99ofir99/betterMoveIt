/**
 * "Already on the bus" detection for live navigation.
 *
 * When the rider presses Start while already riding (or boards an earlier /
 * later bus of the planned line), the schedule alone would still say "wait at
 * the boarding stop". This module looks at GPS instead: a position that sits on
 * the leg's line shape, past the boarding stop, and moves forward at vehicle
 * speed means the rider is on board. Pure functions only.
 */

import type { Journey, LatLon, TransitLeg, WalkLeg } from '../types';

/** Max distance from the line shape to count as "on the route". */
export const ON_ROUTE_M = 60;
/** Must be at least this far along the route past the boarding stop. */
export const PAST_BOARD_M = 120;
/** Far enough past the boarding stop to trust a single fix (no speed needed). */
export const FAR_PAST_BOARD_M = 350;
/** Faster than walking: ~13 km/h. */
export const VEHICLE_SPEED_MPS = 3.5;

const M_PER_DEG_LAT = 111_320;

/** Point projected onto a polyline: perpendicular distance + distance along it. */
export interface PolylineProjection {
  distM: number;
  alongM: number;
  totalM: number;
}

/** Project pt onto a [lat, lon] polyline (local flat-earth metres; fine for a city leg). */
export function projectOnPolyline(
  pt: LatLon,
  polyline: [number, number][],
): PolylineProjection | null {
  if (polyline.length < 2) return null;
  const kx = M_PER_DEG_LAT * Math.cos((pt.lat * Math.PI) / 180);
  const ky = M_PER_DEG_LAT;
  let best: PolylineProjection | null = null;
  let walked = 0;
  for (let i = 0; i < polyline.length - 1; i++) {
    const ax = (polyline[i][1] - pt.lon) * kx;
    const ay = (polyline[i][0] - pt.lat) * ky;
    const bx = (polyline[i + 1][1] - pt.lon) * kx;
    const by = (polyline[i + 1][0] - pt.lat) * ky;
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    const t = len > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (len * len))) : 0;
    const dist = Math.hypot(ax + t * dx, ay + t * dy);
    if (!best || dist < best.distM) best = { distM: dist, alongM: walked + t * len, totalM: 0 };
    walked += len;
  }
  if (best) best.totalM = walked;
  return best;
}

/** The leg's line shape, falling back to a polyline through its stops. */
export function transitLegPolyline(leg: TransitLeg): [number, number][] {
  if (leg.geometry && leg.geometry.length >= 2) return leg.geometry;
  const pts: [number, number][] = [];
  for (const s of leg.intermediateStops ?? []) {
    if (s.lat != null && s.lon != null && Number.isFinite(s.lat) && Number.isFinite(s.lon)) pts.push([s.lat, s.lon]);
  }
  if (pts.length >= 2) return pts;
  return [
    [leg.from.lat, leg.from.lon],
    [leg.to.lat, leg.to.lon],
  ];
}

/** Where the rider is along a transit leg, if they are on its route. */
export interface OnRouteFix {
  legIndex: number;
  /** Metres along the leg's shape. */
  alongM: number;
  /** Metres past the boarding stop. */
  pastBoardM: number;
  /** Metres still to ride to the alight stop. */
  toAlightM: number;
  /** 0–1 along the ride (board → alight). */
  fraction: number;
}

/** Locate pos on one transit leg: null unless it is on the route between board and alight. */
export function onRouteFix(journey: Journey, legIndex: number, pos: LatLon): OnRouteFix | null {
  const leg = journey.legs[legIndex];
  if (!leg || leg.mode !== 'transit') return null;
  const line = transitLegPolyline(leg);
  const me = projectOnPolyline(pos, line);
  if (!me || me.distM > ON_ROUTE_M) return null;
  const board = projectOnPolyline({ lat: leg.from.lat, lon: leg.from.lon }, line);
  const alight = projectOnPolyline({ lat: leg.to.lat, lon: leg.to.lon }, line);
  const boardAlong = board?.alongM ?? 0;
  const alightAlong = alight?.alongM ?? me.totalM;
  if (alightAlong <= boardAlong) return null;
  if (me.alongM < boardAlong || me.alongM > alightAlong + 30) return null;
  const span = alightAlong - boardAlong;
  return {
    legIndex,
    alongM: me.alongM,
    pastBoardM: me.alongM - boardAlong,
    toAlightM: Math.max(0, alightAlong - me.alongM),
    fraction: Math.max(0, Math.min(1, (me.alongM - boardAlong) / span)),
  };
}

/** True when pos lies on one of the walk legs before transit leg `upTo` (walking to the stop). */
function onEarlierWalkPath(journey: Journey, fromLeg: number, upTo: number, pos: LatLon): boolean {
  for (let i = fromLeg; i < upTo; i++) {
    const leg = journey.legs[i];
    if (!leg || leg.mode !== 'walk') continue;
    const w = leg as WalkLeg;
    const line: [number, number][] =
      w.geometry && w.geometry.length >= 2
        ? w.geometry
        : w.from && w.to
          ? [
              [w.from.lat, w.from.lon],
              [w.to.lat, w.to.lon],
            ]
          : [];
    const p = projectOnPolyline(pos, line);
    if (p && p.distM <= 40) return true;
  }
  return false;
}

/** One GPS sample on a candidate transit leg. */
export interface OnRouteSample {
  legIndex: number;
  alongM: number;
  /** Epoch ms. */
  at: number;
}

/**
 * First transit leg at or after `fromLeg` whose route the rider is on, past its
 * boarding stop. Candidates only — confirm with {@link confirmsOnboard}.
 */
export function findOnRouteLeg(journey: Journey, fromLeg: number, pos: LatLon): OnRouteFix | null {
  for (let i = Math.max(0, fromLeg); i < journey.legs.length; i++) {
    const fix = onRouteFix(journey, i, pos);
    if (fix && fix.pastBoardM >= PAST_BOARD_M) return fix;
  }
  return null;
}

/**
 * Decide whether a candidate fix means "on board":
 * - far past the boarding stop and not on the walk to it, or
 * - moving forward along the route faster than walking (recent samples).
 */
export function confirmsOnboard(
  journey: Journey,
  fromLeg: number,
  fix: OnRouteFix,
  pos: LatLon,
  history: OnRouteSample[],
  nowMs: number,
): boolean {
  const walkingToStop = onEarlierWalkPath(journey, fromLeg, fix.legIndex, pos);
  if (fix.pastBoardM >= FAR_PAST_BOARD_M && !walkingToStop) return true;
  const same = history.filter((s) => s.legIndex === fix.legIndex && nowMs - s.at <= 45_000);
  for (const s of same) {
    const dt = (nowMs - s.at) / 1000;
    const dAlong = fix.alongM - s.alongM;
    if (dt >= 4 && dAlong >= 40 && dAlong / dt >= VEHICLE_SPEED_MPS) return true;
  }
  return false;
}

/** Keep the last ~45 s of samples, at most one per second. */
export function pushSample(history: OnRouteSample[], sample: OnRouteSample): OnRouteSample[] {
  const recent = history.filter((s) => sample.at - s.at <= 45_000);
  const last = recent[recent.length - 1];
  if (last && sample.at - last.at < 1000 && last.legIndex === sample.legIndex) return recent;
  return [...recent, sample].slice(-60);
}

/**
 * Index of the stop the rider is at / has just passed, by projecting the GPS fix
 * and every stop onto the line shape. Null when pos is off the route.
 */
export function gpsStopCursor(leg: TransitLeg, pos: LatLon): number | null {
  const stops = leg.intermediateStops;
  if (!stops || stops.length === 0) return null;
  const line = transitLegPolyline(leg);
  const me = projectOnPolyline(pos, line);
  if (!me || me.distM > ON_ROUTE_M) return null;
  let cursor = 0;
  let prevAlong = -Infinity;
  for (let i = 0; i < stops.length; i++) {
    const s = stops[i]!;
    if (s.lat == null || s.lon == null || !Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
    const p = projectOnPolyline({ lat: s.lat, lon: s.lon }, line);
    if (!p) continue;
    // Stops are in ride order; keep along monotonic so loops don't confuse it.
    const along = Math.max(p.alongM, prevAlong);
    prevAlong = along;
    // Within ~40 m before a stop counts as "at" it (bus pulling in).
    if (along <= me.alongM + 40) cursor = i;
  }
  return cursor;
}
