import './env.js'; // must stay first: loads .env before other modules read process.env
import express from 'express';
import compression from 'compression';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getStore, haversine } from './store.js';
import { JourneyPlanner } from './raptor.js';
import { departuresAtStop, nextDepartureAtStop, nextForRouteAtStop, routeTimetableAtStop } from './departures.js';
import { fetchActiveVehicles, fetchStopMonitoring, siriConfigured, tripLiveFeed } from './siri.js';
import { israelMidnightMs, liveForPlannedTrip, liveTripsFromFeed } from './liveTrips.js';
import { applyVehicleEtas } from './vehicleEta.js';
import { vehicleRoute } from './vehicleRoute.js';
import { assignLiveToGroups } from './liveAssign.js';
import { isLightRailOperator } from './lightRailBrand.js';
import { vehicleKeyMatcher } from './vehicleKeys.js';
import { matchesAllWords, nameNearPlaceSearch, normalizePlaceQuery } from './placeSplit.js';
import {
  buildAccuracyFields,
  distanceToPolyline,
  GPS_MEDIUM_SEC,
  OFF_ROUTE_M,
  signalAgeSec,
} from './arrivalAccuracy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 8787;

const store = getStore();
const planner = new JourneyPlanner(store);

console.log(
  `[transit] loaded ${store.counts.stops} stops, ${store.counts.routes} routes, ` +
    `${store.counts.stopTimes.toLocaleString()} departures in ${store.loadMs}ms ` +
    `(index ${store.buildMs}ms, transfers ${store.transferBuildMs ?? 0}ms)`
);

const app = express();
app.use(compression());
app.use(express.json());
// Allow the Vite dev origin when someone hits the API host directly.
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const jerusalemClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jerusalem',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** Seconds since midnight in Asia/Jerusalem for an instant. */
function feedClockSeconds(date) {
  const [h, m, sec] = jerusalemClock.format(date).split(':').map(Number);
  return h * 3600 + m * 60 + sec;
}

/** Feed-local now: the feed is Asia/Jerusalem. */
function feedClock(dateParam, timeParam) {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jerusalem',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hour12: false,
  }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const dateInt = dateParam ? Number(dateParam) : Number(`${get('year')}${get('month')}${get('day')}`);
  const h = Number(get('hour')) % 24;
  const seconds = timeParam
    ? timeParam.split(':').reduce((acc, v, i) => acc + Number(v) * (i === 0 ? 3600 : i === 1 ? 60 : 1), 0)
    : h * 3600 + Number(get('minute')) * 60 + Number(get('second'));

  // YYYYMMDD → calendar day. `% 10000` would keep the month (e.g. 1126) and
  // compute the wrong weekday, so depart-at / calendars miss today's service.
  const y = Math.floor(dateInt / 10000);
  const m = Math.floor((dateInt % 10000) / 100);
  const d = dateInt % 100;
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return { dateInt, seconds, dow };
}

{
  // Prebuild today's active-trip index so the first /api/plan is not cold.
  const warm = feedClock();
  const tDay = Date.now();
  const day = store.ensureDayIndex(warm.dateInt, warm.dow);
  console.log(
    `[transit] day index ${warm.dateInt}: ${day.total.toLocaleString()} active stop-visits ` +
      `in ${Date.now() - tDay}ms`
  );
}
// Small one-off indexes, built now rather than on some rider's first tap.
store.stopHasDepartures(0);
store.searchRoutes('1', 1);

// ------------------------------------------------------------------ live trips

/**
 * Express 4 does not catch a rejected async handler (the process would die on it):
 * hand the error to Express like a thrown one in a plain handler.
 */
const safe = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/**
 * Trip-exact live data for boards (see liveTrips.js), or null when the feed cannot name
 * trips or the caller asked about another time than now. Never waits long on the feed:
 * after `waitMs` the last known positions are used (old fixes fall back to the timetable).
 */
let lastLiveUseMs = 0;
async function liveNow(req, waitMs = 3500) {
  if (!tripLiveFeed || req?.query?.date || req?.query?.time) return null;
  lastLiveUseMs = Date.now();
  let vehicles = null;
  try {
    const res = await Promise.race([
      fetchActiveVehicles({}),
      new Promise((resolve) => setTimeout(() => resolve(null), waitMs)),
    ]);
    vehicles = res?.vehicles?.length ? res.vehicles : null;
  } catch {
    /* live data is best-effort */
  }
  return { trips: liveTripsFromFeed(store, vehicles), nowMs: Date.now() };
}

// Keep the feed warm while riders are around (it changes once a minute). Before, the
// first board after a quiet few minutes, or after a restart, was built on old or no
// positions and showed timetable times, which then jumped once the feed came in.
if (tripLiveFeed) {
  const warmLive = () => void fetchActiveVehicles({}).catch(() => {});
  warmLive();
  setInterval(() => {
    if (Date.now() - lastLiveUseMs < 5 * 60_000) warmLive();
  }, 50_000).unref();
}

// ------------------------------------------------------------------ health

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    counts: store.counts,
    loadMs: store.loadMs,
    indexMs: store.buildMs,
    generatedAt: store.meta.generatedAt,
    bbox: store.meta.bbox,
    agencies: store.meta.agencies?.slice(0, 200),
    siri: siriConfigured(),
  });
});

// ------------------------------------------------------------------ places

app.get('/api/search', (req, res) => {
  const q = String(req.query.q || '');
  if (q.trim().length < 1) return res.json({ results: [] });
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  const bias = Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
  const stops =
    q.trim().length >= 2
      ? store.searchStops(q, 18, bias).map((s) => ({ kind: 'stop', ...s }))
      : [];
  const lines = store.searchRoutes(q, 12, bias).map((r) => ({ kind: 'line', ...r }));
  res.json({ results: [...lines, ...stops] });
});

app.get('/api/nearby', safe(async (req, res) => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  const radius = Number(req.query.radius || 700);
  const withDepartures = req.query.withDepartures === '1' || req.query.withDepartures === 'true';
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return res.status(400).json({ error: 'lat/lon required' });
  }
  const clock = feedClock(req.query.date, req.query.time);
  // Ask for a few more, then drop the stops nobody can board at (a central station's
  // drop-off bay used to be the "nearest station", with arriving buses listed as leaving).
  const want = withDepartures ? 18 : 30;
  const near = store
    .nearby(lat, lon, radius, want + 8)
    .filter((n) => store.stopHasDepartures(n.stop))
    .slice(0, want);
  // Same live times as the stop's own board (a short wait: this list must stay snappy).
  const live = withDepartures ? await liveNow(req, 400) : null;
  const stops = near.map((n) => {
    const stop = { ...store.stopObject(n.stop), distance: Math.round(n.distance) };
    if (!withDepartures) return stop;
    const board = departuresAtStop(store, n.stop, clock, 5400, 4, live);
    return {
      ...stop,
      departures: board.departures.slice(0, 4).map((d) => ({
        route: d.route,
        headsign: d.headsign,
        minutes: d.next[0]?.minutes ?? null,
        next: d.next.slice(0, 2),
      })),
    };
  });
  // withLines=1: the lines that serve these stops, frequent + close first. Uses
  // the whole timetable, so it still answers at night or on Shabbat.
  let lines;
  if (req.query.withLines === '1' || req.query.withLines === 'true') {
    const score = new Map();
    for (const n of near.slice(0, 12)) {
      const weight = 1 / (1 + n.distance / 200);
      const perRoute = new Map();
      for (let i = store.stopTripStart[n.stop]; i < store.stopTripStart[n.stop + 1]; i++) {
        const r = store.tripRoute[store.stopTripTrip[i]];
        perRoute.set(r, (perRoute.get(r) || 0) + 1);
      }
      for (const [r, trips] of perRoute) {
        const prev = score.get(r) || { score: 0, distance: n.distance };
        prev.score += trips * weight;
        prev.distance = Math.min(prev.distance, n.distance);
        score.set(r, prev);
      }
    }
    lines = [...score.entries()]
      .sort((a, b) => b[1].score - a[1].score)
      .slice(0, Math.min(Number(req.query.limit) || 20, 50))
      .map(([r, s]) => ({ ...store.routeObject(r), distance: Math.round(s.distance) }));
  }
  res.json(lines ? { stops, lines, time: clock } : { stops, time: clock });
}));

/** Live departures at a stop for the next N minutes (the "arrivals board"). */
app.get('/api/stop/:id/departures', async (req, res) => {
  const stopIdx = store.stopIndexByGtfsId.get(req.params.id);
  if (stopIdx === undefined) return res.status(404).json({ error: 'unknown stop' });
  const clock = feedClock(req.query.date, req.query.time);
  const horizon = Number(req.query.horizon || 7200);
  // Feed that names each bus's trip: every time on the board is that trip's timetable
  // time plus its measured delay (liveTrips.js). Otherwise the older overlays below.
  const tripLive = await liveNow(req);
  const board = departuresAtStop(store, stopIdx, clock, horizon, 120, tripLive);

  // Overlay SIRI expected times when a key is configured; else estimate from live vehicles.
  // Moovit accuracy: green/yellow/red from GPS freshness; black = schedule.
  let live = null;
  const stop = store.stopObject(stopIdx);
  const nowMs = Date.now();

  // Default every prediction to schedule (black) until a GPS-backed signal lands.
  for (const g of board.departures) {
    if (!g.next?.length) continue;
    g.next = g.next.map((n) =>
      n.confidence
        ? n
        : { ...n, ...buildAccuracyFields({ source: 'schedule' }) }
    );
  }

  if (!tripLive && siriConfigured() && stop.code) {
    live = await fetchStopMonitoring(stop.code);
    if (live.visits?.length) {
      const routeShort = store.shortNameForLineRef;
      const visitMatches = (g, v) => {
        const fromRef = v.routeId ? routeShort(v.routeId) : '';
        return (
          v.lineName === g.route.shortName ||
          v.lineName === g.route.displayName ||
          (fromRef && (fromRef === g.route.shortName || fromRef === g.route.displayName)) ||
          (g.route.gtfsId && v.routeId === String(g.route.gtfsId))
        );
      };
      // Each SIRI visit (one real bus) goes to one row only: a line's route variants share
      // a number, and every variant used to show the same bus.
      const visitEtaMin = (v) => {
        const exp = Date.parse(v.expected || '');
        return Number.isFinite(exp) ? (exp - nowMs) / 60_000 : null;
      };
      const siriAssigned = assignLiveToGroups(
        board.departures.filter((g) => g.next?.[0]),
        live.visits,
        {
          etaMin: visitEtaMin,
          scheduledMin: (g) => g.next[0].minutes,
          matches: (g, v) => visitMatches(g, v),
          key: (v) => v.vehicleId,
        }
      );
      for (const g of board.departures) {
        const match = siriAssigned.get(g)?.item;
        if (match?.expected) {
          const exp = Date.parse(match.expected);
          if (Number.isFinite(exp)) {
            const minutes = Math.max(0, Math.round((exp - nowMs) / 60_000));
            // Clock-of-day in Israel; getHours() would use the server's zone (UTC on Render).
            const departureSec = feedClockSeconds(new Date(exp));
            const aimedMs = match.aimed ? Date.parse(match.aimed) : NaN;
            const delayMin = Number.isFinite(aimedMs)
              ? Math.round((exp - aimedMs) / 60_000)
              : undefined;

            let offRoute = false;
            if (match.hasVehicleLocation && match.lat != null && match.lon != null) {
              try {
                const detail = store.routeDetail(g.route.index, g.direction);
                if (detail?.geometry?.length) {
                  const dist = distanceToPolyline(match.lat, match.lon, detail.geometry);
                  offRoute = Number.isFinite(dist) && dist > OFF_ROUTE_M;
                }
              } catch {
                /* shape optional */
              }
            }

            const age = match.hasVehicleLocation
              ? signalAgeSec(match.recordedAt, nowMs)
              : null;
            // Without GPS, keep the agency ETA minutes but stay black (schedule-style).
            // Location without a timestamp → treat as "less frequent" (yellow), not green.
            const accuracy = match.hasVehicleLocation
              ? buildAccuracyFields({
                  signalAgeSec: age ?? GPS_MEDIUM_SEC,
                  offRoute,
                  delayMin,
                  vehicleId: match.vehicleId,
                  lastUpdated: match.recordedAt ?? nowMs,
                  source: 'live',
                })
              : buildAccuracyFields({
                  delayMin,
                  source: 'schedule',
                });

            g.next[0] = {
              ...g.next[0],
              minutes,
              departure: departureSec,
              ...accuracy,
            };
            g.live = accuracy.live;
            g.siri = accuracy.live;
          }
        }
      }
    }
  }

  // Hasadna / MOT vehicle positions → ETA + confidence when SM didn't GPS-confirm.
  if (!tripLive) try {
    const d = 0.08; // ~9 km bbox around the stop
    const vehiclesRes = await Promise.race([
      fetchActiveVehicles({
        bbox: [stop.lat - d, stop.lon - d, stop.lat + d, stop.lon + d],
      }),
      new Promise((resolve) => setTimeout(() => resolve(null), 3500)),
    ]);
    if (vehiclesRes?.vehicles?.length) {
      applyVehicleEtas(
        board,
        stop,
        vehiclesRes.vehicles,
        (ref) => store.shortNameForLineRef(ref),
        store,
        nowMs
      );
    }
  } catch {
    /* vehicle overlay is best-effort */
  }

  // Moovit-like: soonest live/scheduled first within each group's next[] already sorted;
  // re-sort groups by soonest minutes so the board reads correctly.
  board.departures.sort((a, b) => {
    const am = a.next?.[0]?.minutes ?? 9999;
    const bm = b.next?.[0]?.minutes ?? 9999;
    return am - bm;
  });

  res.json({
    stop,
    time: clock,
    departures: board.departures,
    rawCount: board.rawCount,
    // Empty board (night / Shabbat): when does this stop see its next bus?
    nextDeparture: board.departures.length ? null : nextDepartureAtStop(store, stopIdx, clock),
    live: live
      ? { configured: live.configured, error: live.error, visitCount: live.visits?.length ?? 0 }
      : { configured: siriConfigured(), error: null, visitCount: 0 },
  });
});

/** Line search — Moovit-style "Lines" tab. */
app.get('/api/lines/search', (req, res) => {
  const q = String(req.query.q || '');
  if (q.trim().length < 1) return res.json({ results: [] });
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  const near = req.query.lat != null && Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
  const results = store.searchRoutes(q, Math.min(Number(req.query.limit) || 40, 80), near);
  res.json({ results });
});

/** Line detail: stops along a representative trip + shape geometry. */
app.get('/api/lines/:id', (req, res) => {
  const routeIdx = Number(req.params.id);
  if (!Number.isInteger(routeIdx)) return res.status(400).json({ error: 'invalid line id' });
  const direction = req.query.direction !== undefined ? Number(req.query.direction) : undefined;
  const detail = store.routeDetail(routeIdx, direction);
  if (!detail) return res.status(404).json({ error: 'unknown line' });
  res.json(detail);
});

/** Per-stop schedule for a line (next departures along the pattern). */
app.get('/api/lines/:id/schedule', safe(async (req, res) => {
  const routeIdx = Number(req.params.id);
  if (!Number.isInteger(routeIdx)) return res.status(400).json({ error: 'invalid line id' });
  const direction = req.query.direction !== undefined ? Number(req.query.direction) : undefined;
  const detail = store.routeDetail(routeIdx, direction);
  if (!detail) return res.status(404).json({ error: 'unknown line' });
  const clock = feedClock(req.query.date, req.query.time);
  const live = await liveNow(req, 1500);
  const stops = detail.stops.map((s) => {
    const stopIdx = store.stopIndexByGtfsId.get(s.id);
    const next =
      stopIdx === undefined
        ? []
        : nextForRouteAtStop(store, stopIdx, routeIdx, clock, 4, detail.direction, live);
    return { ...s, next };
  });
  res.json({
    line: detail.line,
    headsign: detail.headsign,
    direction: detail.direction,
    directions: detail.directions,
    oppositeLineId: detail.oppositeLineId ?? null,
    stops,
    time: clock,
  });
}));

/** A line's timetable at one stop for one day (`day` = 0 today … 6). */
app.get('/api/lines/:id/timetable', (req, res) => {
  const routeIdx = Number(req.params.id);
  if (!Number.isInteger(routeIdx) || !store.routeObject(routeIdx)) {
    return res.status(404).json({ error: 'unknown line' });
  }
  const stopIdx = store.stopIndexByGtfsId.get(String(req.query.stop ?? ''));
  if (stopIdx === undefined) return res.status(404).json({ error: 'unknown stop' });
  const day = Math.max(0, Math.min(6, Number(req.query.day) || 0));
  const direction = req.query.direction !== undefined ? Number(req.query.direction) : undefined;
  const clock = feedClock();
  res.json({
    line: store.routeObject(routeIdx),
    stop: store.stopObject(stopIdx),
    day,
    dow: (clock.dow + day) % 7,
    time: clock,
    departures: routeTimetableAtStop(store, stopIdx, routeIdx, clock, day, direction),
  });
});

/**
 * Live state of planned rides: `q=<trip>@<epochSec>,…` where epochSec is the timetable time
 * the trip leaves the rider's boarding stop. Answers with each trip's delay, so the app
 * shifts every time of that ride (boarding, stops on the way, getting off) by one number.
 */
app.get('/api/trips/live', safe(async (req, res) => {
  const items = String(req.query.q || '')
    .split(',')
    .slice(0, 60)
    .map((part) => {
      const [trip, at] = part.split('@').map(Number);
      return { trip, at };
    })
    .filter((x) => Number.isInteger(x.trip) && Number.isFinite(x.at));
  const live = await liveNow(req, 2500);
  const nowMs = Date.now();
  res.json({
    now: nowMs,
    trips: items.map((x) =>
      live ? liveForPlannedTrip(store, live.trips, x.trip, x.at, nowMs) : { trip: x.trip, at: x.at, live: false },
    ),
  });
}));

/** SIRI vehicle positions (bbox optional: south,west,north,east). */
app.get('/api/vehicles', async (req, res) => {
  const bbox = req.query.bbox
    ? String(req.query.bbox)
        .split(',')
        .map(Number)
    : null;
  const routeId = req.query.routeId ? String(req.query.routeId) : undefined;
  const result = await fetchActiveVehicles({ bbox, routeId });
  // Optional line filter (`k` repeated): only the buses the app will draw.
  const keys = [].concat(req.query.k ?? []).map(String).filter(Boolean);
  const wanted = keys.length ? vehicleKeyMatcher(keys) : null;
  // Light rail (Tevel R1/R3) reports GPS too. Tag it so the client draws a compact
  // tram marker and never matches it to a bus of the same number (R1 ≠ bus 1).
  res.json({
    ...result,
    vehicles: (result.vehicles ?? [])
      .map((v) => (isLightRailOperator(v.operatorRef) ? { ...v, mode: 'tram' } : v))
      .filter((v) => !wanted || wanted(v)),
  });
});

/** The line pattern a live bus is driving: shape split at the bus + stops (passed or ahead). */
app.get('/api/vehicles/route', (req, res) => {
  const q = {
    line: String(req.query.line ?? ''),
    agency: req.query.agency ? String(req.query.agency) : undefined,
    lat: Number(req.query.lat),
    lon: Number(req.query.lon),
    bearing: req.query.bearing !== undefined && req.query.bearing !== '' ? Number(req.query.bearing) : undefined,
  };
  if (!q.line || !Number.isFinite(q.lat) || !Number.isFinite(q.lon)) {
    return res.status(400).json({ error: 'line, lat and lon are required' });
  }
  const route = vehicleRoute(store, q);
  if (!route) return res.status(404).json({ error: 'no matching line near this bus' });
  res.json(route);
});

/** Lightweight service-status banner (SIRI configured / feed age). */
app.get('/api/alerts', async (_req, res) => {
  const alerts = [];
  if (!siriConfigured()) {
    alerts.push({
      id: 'siri-missing',
      title: 'Scheduled times only',
      description: 'Live bus positions need a Ministry of Transport SIRI key (MOT_KEY).',
      severity: 'info',
      affectedRoutes: [],
    });
  }
  res.json({ alerts, siri: siriConfigured() });
});

/** All lines serving a stop (for the stop screen header). */
app.get('/api/stop/:id', (req, res) => {
  const stopIdx = store.stopIndexByGtfsId.get(req.params.id);
  if (stopIdx === undefined) return res.status(404).json({ error: 'unknown stop' });
  const routes = new Map();
  const start = store.stopTripStart[stopIdx];
  const end = store.stopTripStart[stopIdx + 1];
  for (let idx = start; idx < end; idx++) {
    const trip = store.stopTripTrip[idx];
    const routeIdx = store.tripRoute[trip];
    routes.set(routeIdx, (routes.get(routeIdx) || 0) + 1);
  }
  res.json({
    stop: store.stopObject(stopIdx),
    routes: [...routes.keys()].map((r) => ({ ...store.routeObject(r), trips: routes.get(r) })).sort((a, b) => b.trips - a.trips),
  });
});

// ------------------------------------------------------------------ plan

const PLAN_CACHE_MS = 60_000;
const PLAN_CACHE_MAX = 200;
/** @type {Map<string, {at:number, body:object}>} */
const planCache = new Map();
function rememberPlan(key, body) {
  const now = Date.now();
  for (const [k, v] of planCache) {
    if (planCache.size < PLAN_CACHE_MAX && now - v.at < PLAN_CACHE_MS) break;
    planCache.delete(k); // oldest first (Map keeps insertion order)
  }
  planCache.set(key, { at: now, body });
}

/** Live state of each ride in planned journeys (same shape as /api/trips/live). */
function plannedRidesLive(journeys, dateInt, live) {
  const midnightSec = israelMidnightMs(dateInt) / 1000;
  const out = [];
  const seen = new Set();
  for (const j of journeys ?? []) {
    for (const leg of j.legs ?? []) {
      if (leg.mode !== 'transit' || leg.tripIndex == null) continue;
      const at = midnightSec + leg.departure;
      const key = `${leg.tripIndex}@${at}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(liveForPlannedTrip(store, live.trips, leg.tripIndex, at, live.nowMs));
    }
  }
  return out;
}

/**
 * Arrive by `target` (seconds): the planner only searches forwards from a leave time, so
 * find how long the trip takes, then try leave times just early enough and step back
 * until one arrives on time. Before, the app searched from two hours earlier and showed
 * whatever left first, often arriving 1-2 hours too soon.
 */
const ARRIVE_BY_BUDGET_MS = Number(process.env.ARRIVE_BY_BUDGET_MS || 6000);
function planArriveBy(args, target) {
  const run = (sec) => planner.plan({ ...args, secondsSinceMidnight: Math.max(0, sec), quick: true });
  const first = run(target - 2 * 3600);
  if (!first.journeys?.length) return first;
  const onTime = new Map();
  const add = (r) => {
    let added = 0;
    for (const j of r.journeys ?? []) {
      if (j.arrivalSeconds > target || onTime.has(j.legSignature)) continue;
      onTime.set(j.legSignature, j);
      added++;
    }
    return added;
  };
  const dur = Math.min(...first.journeys.map((j) => j.arrivalSeconds - j.departSeconds));
  let t = target - dur - 3 * 60;
  let hits = 0;
  const floor = target - dur - 2.5 * 3600;
  // Each try is a search of its own (seconds on a small server for a cross-country
  // trip): once the time is spent, answer with what was found.
  const t0 = Date.now();
  const spent = () => Date.now() - t0 > ARRIVE_BY_BUDGET_MS;
  for (let i = 0; i < 10 && hits < 3 && t > floor && !(i > 0 && spent()); i++) {
    if (add(run(t))) {
      // The first leave time that works: one leaving a few minutes later may too.
      if (!hits && !spent()) add(run(t + 4 * 60));
      hits++;
    }
    // Nothing on time yet: a little earlier. Found one: an earlier alternative or two.
    t -= hits ? 15 * 60 : 8 * 60;
  }
  if (!onTime.size) add(first);
  // Nothing arrives on time (too early in the day): the least-late options.
  if (!onTime.size) return first;
  const journeys = [...onTime.values()].sort((x, y) => y.arrivalSeconds - x.arrivalSeconds);
  return { ...first, journeys };
}

app.post('/api/plan', safe(async (req, res) => {
  const { from, to, date } = req.body || {};
  // Arrive by HH:MM: the search runs backwards from that time (planArriveBy).
  const arriveBy = /^\d{1,2}:\d{2}(:\d{2})?$/.test(req.body?.arriveBy ?? '') ? req.body.arriveBy : null;
  const time = arriveBy ?? req.body?.time;
  // Home card: only the soonest arrival, ~2 RAPTOR passes instead of ~15 (see plan()).
  const quick = req.body?.quick === true;
  // Same range as the Settings slider; an unbounded value makes every search crawl.
  const maxWalk = Math.min(3000, Math.max(300, Number(req.body?.maxWalk) || 1200));
  if (!from || !to) return res.status(400).json({ error: 'from/to required' });
  const { dateInt, seconds, dow } = feedClock(date, time);

  const resolve = (p) => {
    // Door-to-door: address / map-pick places keep their lat/lon so RAPTOR
    // walks to the nearest stop. Stop picks (stopId set) snap to GTFS coords.
    if (!p.stopId && Number.isFinite(p.lat) && Number.isFinite(p.lon)) {
      return { lat: p.lat, lon: p.lon, name: p.name || p.label || 'Point' };
    }
    if (p.stopId) {
      const i = store.stopIndexByGtfsId.get(p.stopId);
      if (i === undefined) return null;
      return { lat: store.stopLat[i], lon: store.stopLon[i], name: store.stopName[i] };
    }
    if (Number.isFinite(p.lat) && Number.isFinite(p.lon)) {
      return { lat: p.lat, lon: p.lon, name: p.name || p.label || 'Point' };
    }
    return null;
  };
  const a = resolve(from);
  const b = resolve(to);
  if (!a || !b) return res.status(400).json({ error: 'unresolvable endpoints' });

  // Same trip asked again within the minute (home card, then tapping it to open the
  // results; a reload after a slow cold start): answer from memory. One search is
  // ~15 RAPTOR passes, which take seconds on Render's free CPU.
  const cacheKey = [
    a.lat.toFixed(4), a.lon.toFixed(4), a.name ?? '',
    b.lat.toFixed(4), b.lon.toFixed(4), b.name ?? '',
    dateInt, Math.floor(seconds / 60), maxWalk, time ? 1 : 0, arriveBy ? 'arr' : '',
  ].join('|');
  // A quick ask is also answered by a full plan of the same trip (it holds more).
  const cached =
    planCache.get(cacheKey) ?? (quick ? planCache.get(`${cacheKey}|quick`) : undefined);
  if (cached && Date.now() - cached.at < PLAN_CACHE_MS) {
    return res.json({ ...cached.body, elapsedMs: 0, cached: true });
  }

  const t0 = Date.now();
  // Leaving now: plan around where the buses really are (late ones still catchable,
  // early ones already gone). A chosen time or day keeps the plain timetable.
  const live = !date && !time ? await liveNow(null, 1500) : null;
  const planArgs = { from: a, to: b, dateInt, dow, maxWalkM: Number(maxWalk) || 1200 };
  let result = arriveBy
    ? planArriveBy(planArgs, seconds)
    : planner.plan({ ...planArgs, secondsSinceMidnight: seconds, live, quick });

  // Depart-now only: if nothing left tonight, roll to tomorrow morning so the
  // UI can still show a nearest bus. Explicit depart-at / arrive-by must keep
  // the requested clock (Moovit) — never silently jump to 4:00.
  let usedNextDay = false;
  /** Feed date the returned clock times belong to (YYYYMMDD). */
  let serviceDateInt = dateInt;
  const explicitTime = Boolean(time);
  if (!result.journeys?.length && !explicitTime) {
    const y = Math.floor(dateInt / 10000);
    const m = Math.floor((dateInt % 10000) / 100);
    const d = dateInt % 100;
    const next = new Date(Date.UTC(y, m - 1, d + 1));
    const nextDateInt = Number(
      `${next.getUTCFullYear()}${String(next.getUTCMonth() + 1).padStart(2, '0')}${String(next.getUTCDate()).padStart(2, '0')}`
    );
    const nextDow = next.getUTCDay();
    result = planner.plan({
      from: a,
      to: b,
      dateInt: nextDateInt,
      dow: nextDow,
      secondsSinceMidnight: 4 * 3600,
      maxWalkM: Number(maxWalk) || 1200,
      quick,
    });
    usedNextDay = Boolean(result.journeys?.length);
    if (usedNextDay) serviceDateInt = nextDateInt;
  }

  const body = {
    ...result,
    // Live state of every planned ride, so the app shows live times at once (it keeps
    // them fresh from /api/trips/live afterwards).
    live: live && !usedNextDay ? plannedRidesLive(result.journeys, serviceDateInt, live) : [],
    nextDay: usedNextDay,
    serviceDate: serviceDateInt,
    query: { from: a, to: b, dateInt, seconds, dow, maxWalk: Number(maxWalk) || 1200 },
  };
  rememberPlan(quick ? `${cacheKey}|quick` : cacheKey, body);
  res.json({ ...body, elapsedMs: Date.now() - t0 });
}));

/** Forward geocoding proxy — avoids browser CORS with Nominatim. */
// Forward geocoding. Nominatim first; Render's shared egress IP gets blocked or
// rate-limited by Nominatim now and then (it answers with an XML error page),
// so fall back to Photon (komoot, same OSM data) and back off Nominatim for a while.
const GEO_UA = { 'User-Agent': 'BetterMoveIt/1.0 (open-source transit app)' };
const geocodeCache = new Map(); // key -> { at, results }
const GEOCODE_TTL_MS = 10 * 60 * 1000;
let nominatimDownUntil = 0;
// Nominatim's usage policy: at most 1 request per second. Inside that gap we
// ask Photon instead of queueing, so typing never waits on the limit.
const NOMINATIM_MIN_GAP_MS = 1000;
let nominatimLastAt = 0;

async function fetchJsonTimeout(url, ms = 6000) {
  const r = await fetch(url, { headers: GEO_UA, signal: AbortSignal.timeout(ms) });
  const type = r.headers.get('content-type') || '';
  if (!r.ok || !type.includes('json')) throw new Error(`HTTP ${r.status} ${type}`);
  return r.json();
}

async function nominatimSearch(q, lat, lon) {
  let url =
    `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}` +
    `&format=jsonv2&limit=5&countrycodes=il&accept-language=he,en`;
  if (lat != null && lon != null) {
    const delta = 0.5;
    url += `&viewbox=${lon - delta},${lat - delta},${lon + delta},${lat + delta}&bounded=0`;
  }
  const json = await fetchJsonTimeout(url);
  if (!Array.isArray(json)) throw new Error('unexpected nominatim payload');
  return json.map((item) => ({
    kind: 'place',
    name: item.display_name?.split(',').slice(0, 3).join(', ') ?? item.name,
    lat: Number(item.lat),
    lon: Number(item.lon),
  }));
}

/** Photon label in the same "name, street, city" shape as the Nominatim one. */
function photonLabel(p = {}) {
  const street = p.street ? (p.housenumber ? `${p.street} ${p.housenumber}` : p.street) : null;
  const parts = [p.name, street, p.city || p.locality || p.district || p.county];
  const out = [];
  for (const x of parts) if (x && !out.includes(x)) out.push(x);
  return out.slice(0, 3).join(', ');
}

async function photonSearch(q, lat, lon, max = 5) {
  // bbox = Israel and the West Bank; Photon has no country filter.
  let url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=${max + 3}&bbox=34.2,29.4,35.95,33.4`;
  if (lat != null && lon != null) url += `&lat=${lat}&lon=${lon}`;
  const json = await fetchJsonTimeout(url);
  return (json.features ?? [])
    .filter((f) => !f.properties?.countrycode || f.properties.countrycode === 'IL' || f.properties.countrycode === 'PS')
    .slice(0, max)
    .map((f) => ({
      kind: 'place',
      name: photonLabel(f.properties),
      lat: Number(f.geometry.coordinates[1]),
      lon: Number(f.geometry.coordinates[0]),
    }))
    .filter((r) => r.name && Number.isFinite(r.lat) && Number.isFinite(r.lon));
}

// House numbers: OSM has none on many Israeli streets (all of שדרות עמק איילון,
// שוהם), so Nominatim/Photon only find the street. Esri's world geocoder has
// Israel's address points and needs no key; ask it whenever the query has a number.
const HAS_NUMBER = /\d/;
async function esriAddressSearch(q, lat, lon) {
  let url =
    'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates' +
    `?SingleLine=${encodeURIComponent(q)}&f=json&countryCode=ISR&langCode=HE&maxLocations=3` +
    '&outFields=Addr_type,Match_addr';
  if (lat != null && lon != null) url += `&location=${lon},${lat}`;
  const json = await fetchJsonTimeout(url, 5000);
  return (json.candidates ?? [])
    .filter(
      (c) =>
        c.score >= 90 &&
        (c.attributes?.Addr_type === 'PointAddress' || c.attributes?.Addr_type === 'StreetAddress') &&
        HAS_NUMBER.test(c.address || '')
    )
    .map((c) => ({
      kind: 'place',
      name: c.attributes?.Match_addr || c.address,
      lat: Number(c.location?.y),
      lon: Number(c.location?.x),
    }))
    .filter((r) => r.name && Number.isFinite(r.lat) && Number.isFinite(r.lon));
}

/** Best Esri match for a place phrase (the anchor of a "name + place" query). */
async function esriAnchor(place, lat, lon) {
  let url =
    'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates' +
    `?SingleLine=${encodeURIComponent(place)}&f=json&countryCode=ISR&langCode=HE&maxLocations=1`;
  if (lat != null && lon != null) url += `&location=${lon},${lat}`;
  const c = (await fetchJsonTimeout(url, 4000)).candidates?.[0];
  if (!c) return null;
  return { lat: Number(c.location?.y), lon: Number(c.location?.x), score: Number(c.score) || 0, name: c.address };
}

/** Places called `name` around a point: Photon and Esri side by side. */
async function placesNamedNear(name, lat, lon) {
  const esriUrl =
    'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates' +
    `?SingleLine=${encodeURIComponent(name)}&f=json&countryCode=ISR&langCode=HE&maxLocations=5` +
    `&location=${lon},${lat}&outFields=Addr_type`;
  const [photon, esri] = await Promise.all([
    photonSearch(name, lat, lon, 12).catch(() => []),
    fetchJsonTimeout(esriUrl, 4000)
      .then((j) =>
        (j.candidates ?? [])
          .filter((c) => c.attributes?.Addr_type === 'POI')
          .map((c) => ({ kind: 'place', name: c.address, lat: Number(c.location?.y), lon: Number(c.location?.x) }))
      )
      .catch(() => []),
  ]);
  return [...photon, ...esri];
}

app.get('/api/geocode', async (req, res) => {
  // iPhone's Hebrew keyboard types ׳ (geresh); OSM names use ' — "ג׳ירף" found nothing.
  const q = normalizePlaceQuery(req.query.q);
  if (!q) return res.json({ results: [] });
  const latN = req.query.lat ? Number(req.query.lat) : NaN;
  const lonN = req.query.lon ? Number(req.query.lon) : NaN;
  const hasBias = Number.isFinite(latN) && Number.isFinite(lonN) && latN !== 0 && lonN !== 0;
  const lat = hasBias ? latN : null;
  const lon = hasBias ? lonN : null;
  // Round the bias so nearby users share cache entries.
  const key = `${q.toLowerCase()}|${hasBias ? `${latN.toFixed(1)},${lonN.toFixed(1)}` : ''}`;
  const hit = geocodeCache.get(key);
  if (hit && Date.now() - hit.at < GEOCODE_TTL_MS) return res.json({ results: hit.results });

  let results = null;
  const errors = [];
  // "ג'ירף צומת סביון": the restaurant near the junction (see placeSplit.js).
  const split = HAS_NUMBER.test(q)
    ? Promise.resolve([])
    : nameNearPlaceSearch(q, {
        anchor: (place) => esriAnchor(place, lat, lon),
        near: placesNamedNear,
      }).catch(() => []);
  const esri = HAS_NUMBER.test(q)
    ? esriAddressSearch(q, lat, lon).catch((e) => {
        errors.push(`esri: ${e.message || e}`);
        return [];
      })
    : Promise.resolve([]);
  const now = Date.now();
  if (now >= nominatimDownUntil && now - nominatimLastAt >= NOMINATIM_MIN_GAP_MS) {
    nominatimLastAt = now;
    try {
      results = await nominatimSearch(q, lat, lon);
    } catch (e) {
      errors.push(`nominatim: ${e.message || e}`);
      nominatimDownUntil = Date.now() + 5 * 60 * 1000;
      console.warn('[geocode] nominatim failed, using photon for 5 min:', e.message || e);
    }
  }
  if (!results || results.length === 0) {
    try {
      const fallback = await photonSearch(q, lat, lon);
      if (fallback.length || !results) results = fallback;
    } catch (e) {
      errors.push(`photon: ${e.message || e}`);
    }
  }
  const [addresses, nearPlace] = await Promise.all([esri, split]);
  // Name-near-place hits go first only when no result matched the whole query
  // ("קניון עזריאלי" finds the mall itself; "ג'ירף צומת סביון" finds nothing whole).
  const wholeMatch = (results ?? []).some((r) => matchesAllWords(r.name, q));
  const first = wholeMatch ? addresses : [...addresses, ...nearPlace];
  const last = wholeMatch ? nearPlace : [];
  if (first.length || last.length) results = [...first, ...(results ?? []), ...last].slice(0, 6);
  if (!results) return res.status(502).json({ error: 'geocode failed', detail: errors.join('; ') });
  if (geocodeCache.size > 2000) geocodeCache.clear();
  geocodeCache.set(key, { at: Date.now(), results });
  res.json({ results });
});

/** Plain walking route via OSRM (used for walking-only options and last mile). */
app.get('/api/walk', async (req, res) => {
  const { fromLat, fromLon, toLat, toLon } = req.query;
  if (!fromLat || !toLat) return res.status(400).json({ error: 'coords required' });
  try {
    const url =
      `https://routing.openstreetmap.de/routed-foot/route/v1/foot/` +
      `${fromLon},${fromLat};${toLon},${toLat}?overview=full&geometries=geojson`;
    const r = await fetch(url, { headers: { 'User-Agent': 'BetterMoveIt/1.0' } });
    const j = await r.json();
    const route = j.routes?.[0];
    if (!route) return res.json({ journey: null });
    res.json({
      journey: {
        distanceM: Math.round(route.distance),
        durationSec: Math.round(route.duration),
        geometry: route.geometry.coordinates, // Already in [lon, lat] format for GeoJSON
        straightLineM: Math.round(
          haversine(Number(fromLat), Number(fromLon), Number(toLat), Number(toLon))
        ),
      },
    });
  } catch (e) {
    res.status(502).json({ error: 'walk routing failed', detail: String(e) });
  }
});

// ------------------------------------------------------------------ static web

const webDist = path.resolve(__dirname, '../../web/dist');
if (fs.existsSync(webDist)) {
  // HTML must not be cached — phones on ngrok otherwise keep a stale SPA shell.
  app.use(express.static(webDist, {
    index: false,
    setHeaders(res, filePath) {
      // sw.js too: phones must see a new deploy's worker right away.
      if (filePath.endsWith('.html') || /[\\/](sw|registerSW)\.js$/.test(filePath)) {
        res.setHeader('Cache-Control', 'no-store');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=300');
      }
    },
  }));
  // SPA fallback for client routes only — never mask missing static assets
  // (Chrome rejects PWA install if /icon-*.png returns HTML).
  app.get(/^\/(?!api\/).*/, (req, res, next) => {
    if (path.extname(req.path)) return next();
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(webDist, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res
      .status(503)
      .type('text/plain')
      .send(
        'The web UI has not been built yet.\n\n' +
          'Run:  npm run build\n' +
          'then restart this server.\n\n' +
          'The JSON API is available under /api/* right now.'
      );
  });
}

app.listen(PORT, () => console.log(`[api] listening on http://localhost:${PORT}`));
