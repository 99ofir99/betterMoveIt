/**
 * Put live buses physically on the drawn route line.
 *
 * GPS fixes sit a few dozen metres beside the road, and a line number such as
 * Kavim 500 covers several variants (Shoham, Kfar Truman, Barkat…) that drive
 * different roads. On the route map we therefore:
 *   - snap a bus that is near its line's shape (and heading the same way)
 *     onto the nearest point of that shape, with the arrow along the line;
 *   - hide a bus of a journey line that is nowhere near the journey's shape
 *     (another variant or the opposite direction), because it is not a bus
 *     the rider can take.
 * Pure, so it is unit-tested without a map.
 */

import type { LatLon, VehiclePosition } from '../types';
import { toPreferredKeySet, vehicleMatchesPreferred } from './prioritizeVehicles';

/** Within this distance a bus is treated as driving on the line. */
export const SNAP_MAX_M = 250;
/** A bus whose GPS arrow points more than this away from the line runs the other way. */
const MAX_HEADING_DIFF = 100;

export interface VehicleTrack {
  /** Live match keys of the line (`agencyId|shortName`). */
  keys: string[];
  /** Shape as [lat, lon][], in driving order. */
  coords: [number, number][];
  /** Hide buses of these keys that are not on this shape (journey legs). */
  exclusive?: boolean;
}

export interface Projection {
  lat: number;
  lon: number;
  /** Distance from the point to the line, metres. */
  distM: number;
  /** Bearing of the matched segment, degrees clockwise from north. */
  bearing: number;
  /** Segment index + fraction, increasing in driving order. */
  along: number;
}

const M_PER_DEG_LAT = 111_320;

/** Nearest point on a polyline (local flat-earth metres; fine at city scale). */
export function projectOntoLine(p: LatLon, coords: [number, number][]): Projection | null {
  if (coords.length < 2) return null;
  const kx = M_PER_DEG_LAT * Math.cos((p.lat * Math.PI) / 180);
  const ky = M_PER_DEG_LAT;
  let best: Projection | null = null;
  for (let i = 0; i < coords.length - 1; i++) {
    const [aLat, aLon] = coords[i];
    const [bLat, bLon] = coords[i + 1];
    const ax = (aLon - p.lon) * kx;
    const ay = (aLat - p.lat) * ky;
    const dx = (bLon - aLon) * kx;
    const dy = (bLat - aLat) * ky;
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const x = ax + dx * t;
    const y = ay + dy * t;
    const d = Math.hypot(x, y);
    if (best && d >= best.distM) continue;
    best = {
      lat: aLat + (bLat - aLat) * t,
      lon: aLon + (bLon - aLon) * t,
      distM: d,
      bearing: len2 > 0 ? ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360 : 0,
      along: i + t,
    };
  }
  return best;
}

function headingDiff(a: number, b: number): number {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return d > 180 ? 360 - d : d;
}

/** Best on-line projection for a vehicle among tracks, or null when it is off all of them. */
function snapOne(v: VehiclePosition, tracks: Array<{ coords: [number, number][] }>): Projection | null {
  let best: Projection | null = null;
  const hasBearing = v.bearing != null && Number.isFinite(v.bearing);
  for (const track of tracks) {
    const proj = projectOntoLine(v, track.coords);
    if (!proj || proj.distM > SNAP_MAX_M) continue;
    if (hasBearing && headingDiff(v.bearing as number, proj.bearing) > MAX_HEADING_DIFF) continue;
    if (!best || proj.distM < best.distM) best = proj;
  }
  return best;
}

/**
 * Snap vehicles onto their line's track. `keepKeys` are lines that must stay
 * visible even off-track (favourites, a line open in the Lines tab).
 */
export function snapVehiclesToTracks(
  vehicles: VehiclePosition[],
  tracks: VehicleTrack[],
  keepKeys: Iterable<string> = [],
): VehiclePosition[] {
  const usable = tracks.filter((t) => t.coords.length >= 2 && t.keys.length);
  if (!usable.length || !vehicles.length) return vehicles;
  const prepared = usable.map((t) => ({ ...t, keySet: toPreferredKeySet(t.keys) }));
  const keep = toPreferredKeySet(keepKeys);
  const out: VehiclePosition[] = [];
  for (const v of vehicles) {
    const mine = prepared.filter((t) => vehicleMatchesPreferred(v, t.keySet));
    if (!mine.length) {
      out.push(v);
      continue;
    }
    const proj = snapOne(v, mine);
    if (proj) {
      out.push({ ...v, lat: proj.lat, lon: proj.lon, bearing: proj.bearing });
      continue;
    }
    const exclusive = mine.some((t) => t.exclusive);
    if (exclusive && !vehicleMatchesPreferred(v, keep)) continue;
    out.push(v);
  }
  return out;
}

/**
 * Pick, among a line's direction shapes, the one this ride follows: it passes
 * both the boarding and the alighting point, boarding first.
 */
export function pickShapeForLeg(
  shapes: [number, number][][],
  from: LatLon,
  to: LatLon,
  maxM = 300,
): [number, number][] | null {
  let best: { coords: [number, number][]; score: number } | null = null;
  for (const coords of shapes) {
    const a = projectOntoLine(from, coords);
    const b = projectOntoLine(to, coords);
    if (!a || !b || a.distM > maxM || b.distM > maxM || a.along > b.along) continue;
    const score = a.distM + b.distM;
    if (!best || score < best.score) best = { coords, score };
  }
  return best?.coords ?? null;
}

/** Part of `coords` from its start up to the point nearest `stop` (the bus's approach). */
export function shapeBefore(coords: [number, number][], stop: LatLon): [number, number][] {
  const proj = projectOntoLine(stop, coords);
  if (!proj) return [];
  const i = Math.floor(proj.along);
  const head = coords.slice(0, i + 1);
  head.push([proj.lat, proj.lon]);
  return head.length >= 2 ? head : [];
}
