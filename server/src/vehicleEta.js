/**
 * Estimate minutes until a live vehicle reaches a stop from GPS position.
 * Used when SIRI Stop Monitoring is unavailable (Hasadna positions only).
 */

import { haversine } from './store.js';
import { modeFamily } from './lightRailBrand.js';
import {
  buildAccuracyFields,
  distanceToPolyline,
  OFF_ROUTE_M,
  signalAgeSec,
} from './arrivalAccuracy.js';
import { assignLiveToGroups } from './liveAssign.js';

const israelClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jerusalem',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** Seconds since midnight in Asia/Jerusalem for an instant. */
export function israelSecondsOfDay(date) {
  const [h, m, sec] = israelClock.format(date).split(':').map(Number);
  return h * 3600 + m * 60 + sec;
}

/** Urban bus default when vehicle speed is missing (~25 km/h). */
const DEFAULT_SPEED_KMH = 25;
const MIN_SPEED_KMH = 8;
const MAX_SPEED_KMH = 80;
const MAX_ETA_MIN = 45;
/** Ignore vehicles farther than this from the stop (metres). */
const MAX_DISTANCE_M = 12_000;
/**
 * Crawl / parked threshold (km/h). A bus that has appeared on the map but has not
 * left its layover yet reports ~0; crow-flies ETA then undercuts the timetable.
 */
const STATIONARY_KMH = 3;
/** How many minutes earlier than schedule GPS must be before we treat it as premature. */
const PREMATURE_LIVE_SLACK_MIN = 2;

/**
 * SIRI / Hasadna `velocity` is km/h. Convert to m/s with sane clamps.
 * @param {number | undefined} raw
 */
function speedMsFromFeed(raw) {
  const kmh = Number(raw);
  if (!Number.isFinite(kmh) || kmh <= 0) {
    return DEFAULT_SPEED_KMH / 3.6;
  }
  const clamped = Math.max(MIN_SPEED_KMH, Math.min(kmh, MAX_SPEED_KMH));
  return clamped / 3.6;
}

/**
 * True when the feed reports the bus as parked / not yet rolling.
 * Missing velocity is *not* stationary — Hasadna often omits it while moving.
 * @param {{ speed?: number } | null | undefined} v
 */
export function isVehicleStationary(v) {
  const kmh = Number(v?.speed);
  if (!Number.isFinite(kmh)) return false;
  return kmh <= STATIONARY_KMH;
}

/**
 * GPS pin is up but the bus has not started its journey: crow-flies minutes would
 * alarm the board (e.g. "3 min" live) while the timetable still says ~10.
 * Keep schedule until it starts moving.
 * @param {number | null | undefined} scheduledMin
 * @param {{ minutes: number, vehicle: object }} eta
 */
export function isPrematureStationaryEta(scheduledMin, eta) {
  if (scheduledMin == null || !Number.isFinite(scheduledMin) || !eta) return false;
  if (!isVehicleStationary(eta.vehicle)) return false;
  return eta.minutes < scheduledMin - PREMATURE_LIVE_SLACK_MIN;
}

/**
 * Does this GPS vehicle run the given line (number + operator, buses only)?
 * @param {{ lineName?: string, routeId?: string, operatorRef?: string }} v
 * @param {{ shortName?: string, displayName?: string, agencyId?: string, type?: number, typeName?: string }} route
 * @param {(lineRef: string) => string} shortNameForLineRef
 */
export function vehicleMatchesRoute(v, route, shortNameForLineRef) {
  if (!v || !route) return false;
  // Light rail / trains have no bus GPS feed; a "1" bus must never drive R1's ETA.
  if (route.type != null && modeFamily(route.type, route.typeName) !== 'bus') return false;
  const names = new Set(
    [route.shortName, route.displayName].filter(Boolean).map((n) => String(n).trim())
  );
  if (names.size === 0) return false;
  const line =
    (v.lineName && String(v.lineName).trim()) ||
    (v.routeId ? shortNameForLineRef(v.routeId) : '') ||
    '';
  if (!line || !names.has(line)) return false;
  // Same number, different operator (Dan 1 vs Kavim 1) — not this line.
  const agencyId = route.agencyId != null ? String(route.agencyId) : '';
  if (agencyId && v.operatorRef && String(v.operatorRef) !== agencyId) return false;
  return true;
}

/**
 * Minutes until a vehicle reaches the stop, from distance and speed (null when too far).
 * @param {{ lat: number, lon: number, code?: string }} stop
 * @param {{ lat: number, lon: number, speed?: number, stopCode?: string }} v
 * @returns {{ minutes: number, distanceM: number, vehicle: object } | null}
 */
export function vehicleEtaToStop(stop, v) {
  if (!stop || !v) return null;
  const distanceM = haversine(v.lat, v.lon, stop.lat, stop.lon);
  if (!Number.isFinite(distanceM) || distanceM > MAX_DISTANCE_M) return null;
  // Already at this stop call — treat as imminent only when truly adjacent.
  if (v.stopCode && stop.code && String(v.stopCode) === String(stop.code) && distanceM < 80) {
    return { minutes: 0, distanceM, vehicle: v };
  }
  const speedMs = speedMsFromFeed(v.speed);
  // Round up partial minutes so a bus 30s away never shows "now" as 0 incorrectly.
  const minutes = Math.max(0, Math.ceil(distanceM / speedMs / 60));
  if (minutes > MAX_ETA_MIN) return null;
  return { minutes, distanceM, vehicle: v };
}

/**
 * Nearest matching vehicle for one line.
 * @param {{ lat: number, lon: number, code?: string }} stop
 * @param {object[]} vehicles
 * @param {object} route
 * @param {(lineRef: string) => string} shortNameForLineRef
 * @returns {{ minutes: number, distanceM: number, vehicle: object } | null}
 */
export function etaFromVehicles(stop, vehicles, route, shortNameForLineRef) {
  if (!stop || !vehicles?.length || !route) return null;
  let best = null;
  for (const v of vehicles) {
    if (!vehicleMatchesRoute(v, route, shortNameForLineRef)) continue;
    const eta = vehicleEtaToStop(stop, v);
    if (!eta) continue;
    if (!best || eta.minutes < best.minutes || (eta.minutes === best.minutes && eta.distanceM < best.distanceM)) {
      best = eta;
    }
  }
  return best;
}

/**
 * @param {object} store
 * @param {{ index?: number }} route
 * @param {number} [direction]
 * @param {{ lat: number, lon: number }} vehicle
 */
function isOffRoute(store, route, direction, vehicle) {
  if (!store || route?.index == null || !vehicle) return false;
  try {
    const detail = store.routeDetail(route.index, direction);
    const geometry = detail?.geometry;
    if (!geometry?.length) return false;
    const dist = distanceToPolyline(vehicle.lat, vehicle.lon, geometry);
    return Number.isFinite(dist) && dist > OFF_ROUTE_M;
  } catch {
    return false;
  }
}

/**
 * Overlay vehicle GPS onto a departures board with Moovit confidence tiers.
 * - If the row already has live confidence, only refresh GPS age / off-route.
 * - Otherwise estimate minutes from the nearest matching vehicle.
 *
 * @param {object} board
 * @param {object} stop
 * @param {object[]} vehicles
 * @param {(lineRef: string) => string} shortNameForLineRef
 * @param {object} [store] GTFS store for off-route shape checks
 * @param {number} [nowMs]
 */
export function applyVehicleEtas(
  board,
  stop,
  vehicles,
  shortNameForLineRef,
  store = null,
  nowMs = Date.now()
) {
  if (!board?.departures?.length || !vehicles?.length) return board;

  // One ETA per vehicle (it does not depend on which row shows it).
  const etas = [];
  for (const v of vehicles) {
    const eta = vehicleEtaToStop(stop, v);
    if (eta) etas.push(eta);
  }
  if (!etas.length) return board;
  const vehicleKey = (eta) =>
    eta.vehicle?.vehicleId != null ? String(eta.vehicle.vehicleId) : undefined;

  const rows = board.departures.filter((g) => g.next?.[0]);
  const isLive = (g) => Boolean(g.next[0].live && g.next[0].confidence && g.next[0].confidence !== 'none');
  // Buses already on the board (SIRI with VehicleRef) can't be shown again on another row.
  const taken = new Set();
  for (const g of rows) {
    if (isLive(g) && g.next[0].vehicleId != null) taken.add(String(g.next[0].vehicleId));
  }

  // Rows that already have a strong live prediction — attach their own bus's GPS signal.
  const liveRows = rows.filter(isLive);
  const refresh = new Map();
  for (const g of liveRows) {
    const id = g.next[0].vehicleId;
    if (id == null) continue;
    const eta = etas.find((e) => vehicleKey(e) === String(id));
    if (eta) refresh.set(g, eta);
  }
  const liveNoId = liveRows.filter((g) => g.next[0].vehicleId == null);
  for (const [g, { item }] of assignLiveToGroups(liveNoId, etas, {
    etaMin: (e) => e.minutes,
    scheduledMin: (gr) => gr.next[0].minutes,
    matches: (gr, e) => vehicleMatchesRoute(e.vehicle, gr.route, shortNameForLineRef),
    key: vehicleKey,
    taken,
  })) {
    refresh.set(g, item);
  }
  for (const [g, eta] of refresh) {
    const first = g.next[0];
    const age = signalAgeSec(eta.vehicle.timestamp, nowMs);
    const offRoute = isOffRoute(store, g.route, g.direction, eta.vehicle);
    const accuracy = buildAccuracyFields({
      signalAgeSec: age,
      offRoute,
      delayMin: first.delayMin,
      vehicleId: eta.vehicle.vehicleId,
      lastUpdated: eta.vehicle.timestamp,
      source: 'live',
    });
    // Prefer stronger existing confidence unless vehicle is clearly fresher/off-route.
    if (offRoute || !first.signalAgeSec || (age != null && age < first.signalAgeSec)) {
      g.next[0] = { ...first, ...accuracy };
      g.live = accuracy.live;
      g.siri = accuracy.live;
    }
  }

  // Schedule-only rows: each remaining bus goes to one row (route variants share a number).
  const scheduleRows = rows.filter((g) => !isLive(g));
  const assigned = assignLiveToGroups(scheduleRows, etas, {
    etaMin: (e) => e.minutes,
    scheduledMin: (g) => g.next[0].minutes,
    matches: (g, e) => {
      if (!vehicleMatchesRoute(e.vehicle, g.route, shortNameForLineRef)) return false;
      const scheduled = g.next[0].minutes;
      // Wildly earlier than a far schedule AND far away (>3km) — likely the opposite direction.
      return !(scheduled != null && scheduled > 20 && e.minutes < scheduled - 15 && e.distanceM > 3000);
    },
    key: vehicleKey,
    taken,
  });
  for (const [g, { item: eta }] of assigned) {
    const first = g.next[0];
    // Sitting at the origin / layover with a GPS pin: keep the timetable until it rolls.
    if (isPrematureStationaryEta(first.minutes, eta)) {
      g.next[0] = {
        ...first,
        ...(eta.vehicle?.vehicleId != null
          ? { vehicleId: String(eta.vehicle.vehicleId) }
          : {}),
        ...(eta.vehicle?.timestamp != null ? { lastUpdated: eta.vehicle.timestamp } : {}),
      };
      continue;
    }
    const arrive = new Date(nowMs + eta.minutes * 60_000);
    // Israel clock-of-day; getHours() used the server zone (UTC on Render → "21:11" at 23:11).
    const departureSec = israelSecondsOfDay(arrive);
    const age = signalAgeSec(eta.vehicle?.timestamp, nowMs);
    const offRoute = isOffRoute(store, g.route, g.direction, eta.vehicle);
    const accuracy = buildAccuracyFields({
      signalAgeSec: age,
      offRoute,
      vehicleId: eta.vehicle?.vehicleId,
      lastUpdated: eta.vehicle?.timestamp,
      source: 'live',
    });

    g.next[0] = {
      ...first,
      minutes: eta.minutes,
      departure: departureSec,
      ...accuracy,
    };
    g.live = accuracy.live;
    g.siri = accuracy.live;
  }
  return board;
}
