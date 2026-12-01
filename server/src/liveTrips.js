/**
 * Trip-exact live arrivals.
 *
 * The vehicle feed says, for every bus, which line it drives (LineRef = GTFS route_id),
 * when that ride was scheduled to leave its first stop, and how far along the route it is.
 * That pins the bus to one timetable trip, so instead of guessing "the nearest bus of this
 * number" and dividing crow-flies distance by speed, we know:
 *
 *   delay = (time of the GPS fix) − (timetable time at the place the bus is)
 *   arrival at any later stop = timetable time there + delay
 *
 * Measured on 45 minutes of the national feed (5,800 rides, Sunday evening), mean error:
 *   3–6 min ahead   timetable 5.5 min · crow-flies 2.1 · this 1.3
 *   10–15 min ahead timetable 6.3 min · crow-flies 6.9 · this 2.7
 *   20–30 min ahead timetable 7.7 min · crow-flies 14.2 · this 4.6
 *
 * One delay per trip also keeps every screen coherent: the stop board, the line screen and a
 * planned journey (which names its trip) all derive their times from the same number.
 */

import { addDaysDateInt, DAY_SEC, haversine } from './store.js';
import {
  buildAccuracyFields,
  distanceToPolyline,
  GPS_LOW_SEC,
  OFF_ROUTE_M,
  signalAgeSec,
} from './arrivalAccuracy.js';

/** A bus this close (along the route) to a stop is "at" it. */
const AT_STOP_M = 40;
/** Route distance under which the bus has not really left its first stop. */
const ORIGIN_SLACK_M = 60;
/** "0 m along the route" only means "waiting at the first stop" when it is this near it. */
const ORIGIN_RADIUS_M = 400;
/** An arrival predicted this long ago, with no newer fix, is taken as gone. */
const PASSED_GRACE_MS = 60_000;
/** Delays outside this range mean the bus was matched to the wrong trip. */
const MAX_LATE_SEC = 75 * 60;
const MAX_EARLY_SEC = 25 * 60;
/** How far back a board looks for late buses that are still on their way. */
export const LIVE_LOOKBACK_SEC = MAX_LATE_SEC;

// ------------------------------------------------------------------ Israel clock

const israelParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jerusalem',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

const offsetCache = new Map();
/** Israel's UTC offset (ms) at an instant; cached per quarter hour. */
export function israelOffsetMs(ms) {
  const bucket = Math.floor(ms / 900_000);
  let off = offsetCache.get(bucket);
  if (off !== undefined) return off;
  const p = {};
  for (const part of israelParts.formatToParts(new Date(bucket * 900_000))) p[part.type] = Number(part.value);
  off = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - bucket * 900_000;
  if (offsetCache.size > 2000) offsetCache.clear();
  offsetCache.set(bucket, off);
  return off;
}

/** Israel calendar day and clock of an instant. */
export function israelDayOf(ms) {
  const local = new Date(ms + israelOffsetMs(ms));
  const dateInt = local.getUTCFullYear() * 10000 + (local.getUTCMonth() + 1) * 100 + local.getUTCDate();
  const seconds = local.getUTCHours() * 3600 + local.getUTCMinutes() * 60 + local.getUTCSeconds();
  return { dateInt, dow: local.getUTCDay(), seconds };
}

/** Epoch ms of 00:00 Israel time on a YYYYMMDD day (the zero of that day's GTFS clock). */
export function israelMidnightMs(dateInt) {
  const utc = Date.UTC(Math.floor(dateInt / 10000), Math.floor((dateInt % 10000) / 100) - 1, dateInt % 100);
  // GTFS times count from "noon minus 12 h", which also holds on DST-change days.
  const noon = utc + 12 * 3600_000;
  return noon - israelOffsetMs(noon - 2 * 3600_000) - 12 * 3600_000;
}

function dowOf(dateInt) {
  return new Date(
    Date.UTC(Math.floor(dateInt / 10000), Math.floor((dateInt % 10000) / 100) - 1, dateInt % 100)
  ).getUTCDay();
}

// ------------------------------------------------------------------ trip lookup

/** Per-store lookup tables: GTFS route_id → route index, and each route's trips. */
function tablesFor(store) {
  if (store._liveTables) return store._liveTables;
  const routeByGtfsId = new Map();
  for (let r = 0; r < store.routeCount; r++) {
    const id = store.routeGtfsId?.[r];
    if (id) routeByGtfsId.set(String(id), r);
  }
  const start = new Int32Array(store.routeCount + 1);
  for (let t = 0; t < store.tripCount; t++) start[store.tripRoute[t] + 1]++;
  for (let r = 0; r < store.routeCount; r++) start[r + 1] += start[r];
  const fill = start.slice(0, store.routeCount);
  const trips = new Int32Array(store.tripCount);
  for (let t = 0; t < store.tripCount; t++) trips[fill[store.tripRoute[t]]++] = t;
  store._liveTables = { routeByGtfsId, start, trips, resolved: new Map() };
  return store._liveTables;
}

/**
 * The timetable trip a vehicle is driving: same route, same first-stop departure, running
 * that day. A ride that starts after midnight may belong to yesterday's service (24:xx).
 * @returns {{ trip: number, dateInt: number, midnightMs: number } | null}
 */
export function resolveTrip(store, lineRef, startAtMs) {
  if (!lineRef || !Number.isFinite(startAtMs)) return null;
  const tables = tablesFor(store);
  const key = `${lineRef}|${startAtMs}`;
  const hit = tables.resolved.get(key);
  if (hit !== undefined) return hit;
  let found = null;
  const route = tables.routeByGtfsId.get(String(lineRef));
  if (route !== undefined) {
    const day = israelDayOf(startAtMs);
    const prev = addDaysDateInt(day.dateInt, -1);
    const candidates = [
      { dateInt: day.dateInt, dow: day.dow, sec: day.seconds },
      { dateInt: prev, dow: (day.dow + 6) % 7, sec: day.seconds + DAY_SEC },
    ];
    outer: for (const c of candidates) {
      for (let i = tables.start[route]; i < tables.start[route + 1]; i++) {
        const trip = tables.trips[i];
        if (store.stDeparture[store.tripStopStart[trip]] !== c.sec) continue;
        if (!store.serviceActive(store.tripService[trip], c.dateInt, c.dow)) continue;
        found = { trip, dateInt: c.dateInt, midnightMs: israelMidnightMs(c.dateInt) };
        break outer;
      }
    }
  }
  if (tables.resolved.size > 30_000) tables.resolved.clear();
  tables.resolved.set(key, found);
  return found;
}

/** Timetable seconds at a distance (metres) along a trip, interpolated between stops. */
export function scheduleAtDistance(store, trip, distM) {
  const a = store.tripStopStart[trip];
  const b = store.tripStopStart[trip + 1];
  if (distM <= store.stDist[a]) return store.stDeparture[a];
  for (let i = a; i < b - 1; i++) {
    const d0 = store.stDist[i];
    const d1 = store.stDist[i + 1];
    if (distM < d1) {
      const f = d1 > d0 ? (distM - d0) / (d1 - d0) : 0;
      return store.stDeparture[i] + f * (store.stArrival[i + 1] - store.stDeparture[i]);
    }
  }
  return store.stArrival[b - 1];
}

/** Distance along the trip of a GPS point, from the nearest stop-to-stop segment. */
export function projectOnTrip(store, trip, lat, lon) {
  const a = store.tripStopStart[trip];
  const b = store.tripStopStart[trip + 1];
  const cos = Math.cos((lat * Math.PI) / 180);
  let bestOff = Infinity;
  let bestDist = null;
  for (let i = a; i < b - 1; i++) {
    const s0 = store.stStopIdx[i];
    const s1 = store.stStopIdx[i + 1];
    const ax = store.stopLon[s0] * cos;
    const ay = store.stopLat[s0];
    const dx = store.stopLon[s1] * cos - ax;
    const dy = store.stopLat[s1] - ay;
    const len2 = dx * dx + dy * dy;
    const f = len2 > 0 ? Math.max(0, Math.min(1, ((lon * cos - ax) * dx + (lat - ay) * dy) / len2)) : 0;
    const off = Math.hypot(lon * cos - (ax + f * dx), lat - (ay + f * dy));
    if (off < bestOff) {
      bestOff = off;
      bestDist = store.stDist[i] + f * (store.stDist[i + 1] - store.stDist[i]);
    }
  }
  return bestDist;
}

// ------------------------------------------------------------------ live trips

/**
 * @typedef {object} LiveTrip
 * @property {number} trip store trip index
 * @property {number} dateInt service day (YYYYMMDD) of the ride
 * @property {number} midnightMs epoch ms of that service day's 00:00
 * @property {string} vehicleId
 * @property {number} lat
 * @property {number} lon
 * @property {number} recordedAt epoch ms of the GPS fix
 * @property {number} [feedAt] epoch ms MOT answered the request that carried the fix (raw feed)
 * @property {number} distM metres along the route at the fix
 * @property {number} delaySec late (+) / early (−) against the timetable
 * @property {boolean} started left the first stop
 * @property {boolean} waiting still at the first stop, before its departure time
 * @property {boolean} finished reached the last stop
 */

/**
 * One vehicle → its live trip, or null when it cannot be tied to a timetable trip.
 * @param {{ routeId?: string, startAt?: number, distM?: number, lat: number, lon: number, timestamp: number, vehicleId?: string }} v
 * @returns {LiveTrip | null}
 */
export function liveTripFromVehicle(store, v) {
  const match = resolveTrip(store, v.routeId, v.startAt);
  if (!match) return null;
  const { trip, dateInt, midnightMs } = match;
  const a = store.tripStopStart[trip];
  const b = store.tripStopStart[trip + 1];
  if (b - a < 2) return null;
  const firstDist = store.stDist[a];
  const lastDist = store.stDist[b - 1];
  if (!(lastDist > firstDist)) return null; // feed without distances along the route
  const recordedAt = Number(v.timestamp);
  if (!Number.isFinite(recordedAt)) return null;

  let distM = Number.isFinite(v.distM) ? Number(v.distM) : projectOnTrip(store, trip, v.lat, v.lon);
  if (distM == null) return null;
  const recSec = (recordedAt - midnightMs) / 1000;
  const startSec = store.stDeparture[a];

  let started = distM > firstDist + ORIGIN_SLACK_M;
  let waiting = false;
  let delaySec;
  if (!started) {
    // "0 m" far from the first stop is a bus still driving to its terminal.
    const s0 = store.stStopIdx[a];
    if (haversine(v.lat, v.lon, store.stopLat[s0], store.stopLon[s0]) > ORIGIN_RADIUS_M) return null;
    distM = firstDist;
    // At the terminal: on time until its departure passes, then late by at least this much.
    delaySec = Math.max(0, recSec - startSec);
    waiting = delaySec === 0;
  } else {
    delaySec = recSec - scheduleAtDistance(store, trip, distM);
    if (delaySec > MAX_LATE_SEC || delaySec < -MAX_EARLY_SEC) return null;
  }
  return {
    trip,
    dateInt,
    midnightMs,
    vehicleId: v.vehicleId != null ? String(v.vehicleId) : '',
    lat: v.lat,
    lon: v.lon,
    recordedAt,
    ...(Number.isFinite(v.feedAt) ? { feedAt: Number(v.feedAt) } : {}),
    distM,
    delaySec: Math.round(delaySec),
    started,
    waiting,
    finished: distM >= lastDist - AT_STOP_M,
  };
}

/** Every vehicle's live trip, keyed by trip index (the freshest fix wins). */
export function buildLiveTrips(store, vehicles) {
  const out = new Map();
  for (const v of vehicles ?? []) {
    if (v?.startAt == null) continue;
    const live = liveTripFromVehicle(store, v);
    if (!live) continue;
    const prev = out.get(live.trip);
    if (!prev || live.recordedAt > prev.recordedAt) out.set(live.trip, live);
  }
  return out;
}

let memo = { vehicles: null, store: null, trips: new Map() };
/** buildLiveTrips, recomputed only when the feed cache hands out a new vehicle list. */
export function liveTripsFromFeed(store, vehicles) {
  if (!vehicles) return memo.trips;
  if (memo.vehicles !== vehicles || memo.store !== store) {
    memo = { vehicles, store, trips: buildLiveTrips(store, vehicles) };
  }
  return memo.trips;
}

/** GPS age that sets the colour (see signalAgeSec in arrivalAccuracy.js). */
function liveAgeSec(live, nowMs) {
  return signalAgeSec(live.recordedAt, nowMs, live.feedAt) ?? Infinity;
}

/** True when the bus is clearly away from its own route shape. */
function isOffRoute(store, live) {
  if (live._offRoute !== undefined) return live._offRoute;
  let off = false;
  // A terminal / depot is often beside the shape's first point, so only once under way.
  if (live.started && !live.finished) {
    try {
      const shape = store.tripPolyline?.(store.tripShape[live.trip]);
      if (shape?.length) {
        const d = distanceToPolyline(live.lat, live.lon, shape);
        off = Number.isFinite(d) && d > OFF_ROUTE_M;
      }
    } catch {
      /* shapes are optional */
    }
  }
  live._offRoute = off;
  return off;
}

/**
 * Live prediction for one stop row of a live trip.
 * @param {LiveTrip} live
 * @param {number} row stop_times row of the stop
 * @param {number} nowMs
 * @param {boolean} [arrival] predict the arrival (getting off) rather than the departure
 * @returns {null | { passed: true } | { passed: false, etaMs: number, delaySec: number, fields: object }}
 *   null = fix too old to trust: fall back to the timetable.
 */
export function liveStopEta(store, live, row, nowMs, arrival = false) {
  const ageSec = liveAgeSec(live, nowMs);
  if (!(ageSec <= GPS_LOW_SEC)) return null;
  if (live.finished) return { passed: true };
  const stopDist = store.stDist[row];
  if (stopDist < live.distM - AT_STOP_M) return { passed: true };
  const sched = arrival ? store.stArrival[row] : store.stDeparture[row];
  const etaMs = live.midnightMs + (sched + live.delaySec) * 1000;
  // Predicted to have come a while ago and no newer fix says otherwise.
  if (etaMs < nowMs - PASSED_GRACE_MS) return { passed: true };
  // Waiting at its terminal ahead of time: the timetable still stands, so no live colours.
  const fields = live.waiting
    ? {
        ...buildAccuracyFields({ source: 'schedule' }),
        ...(live.vehicleId ? { vehicleId: live.vehicleId } : {}),
        lastUpdated: live.recordedAt,
      }
    : buildAccuracyFields({
        signalAgeSec: Math.max(0, ageSec),
        offRoute: isOffRoute(store, live),
        delayMin: Math.round(live.delaySec / 60),
        vehicleId: live.vehicleId,
        lastUpdated: live.recordedAt,
        source: 'live',
      });
  return { passed: false, etaMs, delaySec: live.delaySec, fields };
}

/**
 * Live state of a planned ride: trip index + the absolute timetable time (epoch seconds)
 * it leaves the rider's boarding stop. The time both picks the stop and proves the trip
 * index still means the same trip (indexes change when the data is rebuilt nightly).
 */
export function liveForPlannedTrip(store, liveTrips, trip, boardAtSec, nowMs) {
  const base = { trip, at: boardAtSec, live: false };
  if (!Number.isInteger(trip) || trip < 0 || trip >= store.tripCount) return base;
  const live = liveTrips.get(trip);
  if (!live) return base;
  const want = boardAtSec - live.midnightMs / 1000;
  const a = store.tripStopStart[trip];
  const b = store.tripStopStart[trip + 1];
  let row = -1;
  for (let r = a; r < b; r++) {
    if (store.stDeparture[r] === want) {
      row = r;
      break;
    }
  }
  if (row < 0) return base;
  const eta = liveStopEta(store, live, row, nowMs);
  if (!eta) return base;
  if (eta.passed) {
    // Left the boarding stop: the ride itself is still tracked (arrival at later stops).
    const ageSec = liveAgeSec(live, nowMs);
    if (live.finished) return { ...base, passed: true, finished: true };
    return {
      ...base,
      passed: true,
      delaySec: live.delaySec,
      ...buildAccuracyFields({
        signalAgeSec: Math.max(0, ageSec),
        offRoute: isOffRoute(store, live),
        delayMin: Math.round(live.delaySec / 60),
        vehicleId: live.vehicleId,
        lastUpdated: live.recordedAt,
        source: 'live',
      }),
    };
  }
  return { ...base, passed: false, delaySec: eta.delaySec, ...eta.fields };
}

// ------------------------------------------------------------------ planner view

/** "No live data" marker in {@link planLiveArrays}' delay table. */
export const NO_LIVE = -0x80000000;
const planCache = new WeakMap();

/**
 * Live data in the shape the route planner's inner loop wants, for rides of one service
 * day: per trip index the delay (or NO_LIVE) and the distance already driven, and per stop
 * the late buses that have not reached it yet (`lateAt`: stop → [trip, row, trip, row, …]).
 * The planner finds on-time buses by their timetable time as always; `lateAt` hands it the
 * ones whose timetable time has passed but which are still coming.
 * @param {{ trips: Map<number, LiveTrip>, nowMs: number } | null | undefined} live
 * @returns {{ delay: Int32Array, dist: Float32Array, lateAt: Map<number, number[]> } | null}
 */
export function planLiveArrays(store, live, dateInt) {
  if (!live?.trips?.size) return null;
  let perDay = planCache.get(live.trips);
  if (!perDay) planCache.set(live.trips, (perDay = new Map()));
  if (perDay.has(dateInt)) return perDay.get(dateInt);
  const delay = new Int32Array(store.tripCount).fill(NO_LIVE);
  const dist = new Float32Array(store.tripCount);
  const lateAt = new Map();
  let any = false;
  for (const lt of live.trips.values()) {
    if (lt.dateInt !== dateInt) continue;
    if (!(liveAgeSec(lt, live.nowMs) <= GPS_LOW_SEC)) continue;
    delay[lt.trip] = lt.delaySec;
    dist[lt.trip] = lt.finished ? Infinity : lt.distM;
    any = true;
    if (lt.delaySec <= 0 || lt.finished) continue;
    const end = store.tripStopStart[lt.trip + 1] - 1; // nobody boards at the last stop
    for (let row = store.tripStopStart[lt.trip]; row < end; row++) {
      if (lt.distM > store.stDist[row] + AT_STOP_M) continue;
      const stop = store.stStopIdx[row];
      let list = lateAt.get(stop);
      if (!list) lateAt.set(stop, (list = []));
      list.push(lt.trip, row);
    }
  }
  const out = any ? { delay, dist, lateAt } : null;
  perDay.set(dateInt, out);
  return out;
}

export { AT_STOP_M, dowOf as dowOfDateInt };
