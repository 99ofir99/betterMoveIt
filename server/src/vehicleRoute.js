/**
 * Which line pattern (route index + direction) a live bus is driving, and how far
 * along it it is — for "tap a live bus → show its whole route" on the map.
 *
 * SIRI gives operator + line number, not our route index, and one number can be
 * several variants (Kavim 500 → Shoham / Kfar Truman / Barkat) in two
 * directions. We pick the pattern whose shape passes closest to the bus and,
 * when the bus reports a heading, runs the same way.
 */

const DEG = Math.PI / 180;
/** Farther than this from every candidate shape → no match. */
export const MAX_MATCH_M = 400;
/** Wrong-way shapes (both directions share the road) lose by this much. */
const WRONG_WAY_PENALTY_M = 300;

/**
 * Project a point onto a [lat, lon][] polyline.
 * @returns {{ segment: number, frac: number, distM: number, alongM: number, heading: number, lat: number, lon: number } | null}
 */
export function locateOnShape(geometry, lat, lon) {
  if (!geometry || geometry.length < 2) return null;
  const kx = 111_320 * Math.cos(lat * DEG);
  const ky = 110_540;
  let best = null;
  let along = 0;
  for (let i = 0; i < geometry.length - 1; i++) {
    const [aLat, aLon] = geometry[i];
    const [bLat, bLon] = geometry[i + 1];
    const ax = (aLon - lon) * kx;
    const ay = (aLat - lat) * ky;
    const dx = (bLon - aLon) * kx;
    const dy = (bLat - aLat) * ky;
    const len2 = dx * dx + dy * dy;
    let f = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
    f = Math.max(0, Math.min(1, f));
    const px = ax + f * dx;
    const py = ay + f * dy;
    const d = Math.hypot(px, py);
    const segLen = Math.sqrt(len2);
    if (!best || d < best.distM) {
      best = {
        segment: i,
        frac: f,
        distM: d,
        alongM: along + f * segLen,
        heading: ((Math.atan2(dx, dy) / DEG) + 360) % 360,
        lat: aLat + f * (bLat - aLat),
        lon: aLon + f * (bLon - aLon),
      };
    }
    along += segLen;
  }
  return best;
}

function angleDiff(a, b) {
  const d = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return d;
}

/**
 * Split a polyline at a located point: the part already driven and the part ahead.
 */
export function splitShape(geometry, at) {
  const cut = [at.lat, at.lon];
  const traveled = [...geometry.slice(0, at.segment + 1), cut];
  const ahead = [cut, ...geometry.slice(at.segment + 1)];
  return { traveled, ahead };
}

/**
 * @param {import('./store.js').TransitStore} store
 * @param {{ line: string, agency?: string, lat: number, lon: number, bearing?: number }} q
 */
export function vehicleRoute(store, q) {
  const line = String(q.line ?? '').trim();
  if (!line || !Number.isFinite(q.lat) || !Number.isFinite(q.lon)) return null;
  const agency = String(q.agency ?? '').trim();
  let best = null;
  for (let r = 0; r < store.routeCount; r++) {
    if (store.routeShortName[r] !== line) continue;
    if (agency && store.routeAgency[r] !== agency) continue;
    const dirs = store.routeDirections(r);
    for (const d of dirs.length ? dirs : [{ direction: undefined }]) {
      const detail = store.routeDetail(r, d.direction);
      if (!detail?.geometry?.length) continue;
      const at = locateOnShape(detail.geometry, q.lat, q.lon);
      if (!at || at.distM > MAX_MATCH_M) continue;
      let score = at.distM;
      if (Number.isFinite(q.bearing) && angleDiff(q.bearing, at.heading) > 100) {
        score += WRONG_WAY_PENALTY_M;
      }
      if (!best || score < best.score) best = { score, routeIdx: r, detail, at };
    }
  }
  if (!best) return null;
  const { detail, at, routeIdx } = best;
  const { traveled, ahead } = splitShape(detail.geometry, at);
  const stops = detail.stops.map((s) => {
    const p = locateOnShape(detail.geometry, s.lat, s.lon);
    // A stop a few metres behind the bus still counts as "here", not passed.
    const passed = p != null && p.alongM < at.alongM - 30;
    return { ...s, passed };
  });
  return {
    lineId: String(routeIdx),
    line: detail.line,
    headsign: detail.headsign,
    direction: detail.direction,
    stops,
    traveled,
    ahead,
    offsetM: Math.round(at.distM),
  };
}
