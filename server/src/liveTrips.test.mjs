import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TransitStore, haversine } from './store.js';
import { JourneyPlanner } from './raptor.js';
import { departuresAtStop } from './departures.js';
import {
  buildLiveTrips,
  dowOfDateInt,
  israelMidnightMs,
  liveForPlannedTrip,
  liveStopEta,
} from './liveTrips.js';

// Runs on the synthetic sample feed (`npm run data:sample`, part of `npm run setup`).
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data/gtfs-sample');
const skip = fs.existsSync(path.join(dir, 'meta.json')) ? false : 'no sample feed (npm run data:sample)';

const DATE = 20260105; // any day: the sample runs every day
const HOUR = 3600;

/** The sample feed has no distances along the route; give every trip straight-line ones. */
function sampleStore() {
  const store = new TransitStore(dir);
  const dist = new Float32Array(store.stDist.length);
  for (let t = 0; t < store.tripCount; t++) {
    let d = 0;
    for (let r = store.tripStopStart[t]; r < store.tripStopStart[t + 1]; r++) {
      if (r > store.tripStopStart[t]) {
        const p = store.stStopIdx[r - 1];
        const q = store.stStopIdx[r];
        d += haversine(store.stopLat[p], store.stopLon[p], store.stopLat[q], store.stopLon[q]);
      }
      dist[r] = d;
    }
  }
  store.stDist = dist;
  return store;
}

/** A sample trip with ≥ 4 stops whose first departure is the first at/after `afterSec`. */
function pickTrip(store, afterSec) {
  let best = -1;
  for (let t = 0; t < store.tripCount; t++) {
    const a = store.tripStopStart[t];
    const n = store.tripStopStart[t + 1] - a;
    if (n < 4 || store.stDeparture[a] < afterSec) continue;
    if (!(store.stDist[a + n - 1] > store.stDist[a])) continue;
    if (best < 0 || store.stDeparture[a] < store.stDeparture[store.tripStopStart[best]]) best = t;
  }
  assert.ok(best >= 0, 'sample feed has a usable trip');
  return best;
}

/** A vehicle of `trip` that is at stop row `atRow` exactly `lateSec` behind the timetable. */
function vehicleAt(store, trip, atRow, lateSec, { ageSec = 30 } = {}) {
  const a = store.tripStopStart[trip];
  const midnight = israelMidnightMs(DATE);
  const stop = store.stStopIdx[atRow];
  const recordedAt = midnight + (store.stDeparture[atRow] + lateSec) * 1000;
  return {
    v: {
      routeId: String(store.routeGtfsId[store.tripRoute[trip]]),
      startAt: midnight + store.stDeparture[a] * 1000,
      distM: store.stDist[atRow],
      lat: store.stopLat[stop],
      lon: store.stopLon[stop],
      timestamp: recordedAt,
      vehicleId: 'bus-1',
    },
    nowMs: recordedAt + ageSec * 1000,
  };
}

test('a late bus: every stop after it shows timetable + the same delay', { skip }, () => {
  const store = sampleStore();
  const trip = pickTrip(store, 10 * HOUR);
  const a = store.tripStopStart[trip];
  const { v, nowMs } = vehicleAt(store, trip, a + 1, 300);
  const live = buildLiveTrips(store, [v]).get(trip);
  assert.ok(live, 'vehicle is tied to its timetable trip');
  assert.equal(live.delaySec, 300);
  assert.equal(live.dateInt, DATE);

  const midnight = israelMidnightMs(DATE);
  // Stop already behind the bus.
  assert.deepEqual(liveStopEta(store, live, a, nowMs), { passed: true });
  // Stops ahead: timetable + 5 minutes, both for boarding and for getting off.
  for (const row of [a + 2, a + 3]) {
    const dep = liveStopEta(store, live, row, nowMs);
    assert.equal(dep.passed, false);
    assert.equal(dep.etaMs, midnight + (store.stDeparture[row] + 300) * 1000);
    assert.equal(dep.fields.source, 'live');
    const arr = liveStopEta(store, live, row, nowMs, true);
    assert.equal(arr.etaMs, midnight + (store.stArrival[row] + 300) * 1000);
  }
  // A fix older than the "low" tier is not trusted at all.
  assert.equal(liveStopEta(store, live, a + 2, nowMs + 8 * 60 * 1000), null);
});

test('the stop board and a planned ride agree on the same bus', { skip }, () => {
  const store = sampleStore();
  const trip = pickTrip(store, 10 * HOUR);
  const a = store.tripStopStart[trip];
  const { v, nowMs } = vehicleAt(store, trip, a + 1, 240);
  const trips = buildLiveTrips(store, [v]);
  const row = a + 2;
  const stop = store.stStopIdx[row];
  const midnight = israelMidnightMs(DATE);
  const seconds = Math.floor((nowMs - midnight) / 1000);
  const clock = { dateInt: DATE, seconds, dow: dowOfDateInt(DATE) };

  const board = departuresAtStop(store, stop, clock, 7200, 40, { trips, nowMs });
  const onBoard = board.departures
    .flatMap((g) => g.next)
    .find((n) => n.scheduled === store.stDeparture[row] && n.live);
  assert.ok(onBoard, 'the late bus is on the board');
  assert.equal(onBoard.departure, store.stDeparture[row] + 240);

  const planned = liveForPlannedTrip(store, trips, trip, midnight / 1000 + store.stDeparture[row], nowMs);
  assert.equal(planned.live, true);
  assert.equal(planned.passed, false);
  assert.equal(planned.delaySec, 240);
});

test('a bus waiting at its first stop before its time keeps the timetable', { skip }, () => {
  const store = sampleStore();
  const trip = pickTrip(store, 10 * HOUR);
  const a = store.tripStopStart[trip];
  const { v, nowMs } = vehicleAt(store, trip, a, -180);
  const live = buildLiveTrips(store, [v]).get(trip);
  assert.equal(live.waiting, true);
  assert.equal(live.delaySec, 0);
  const eta = liveStopEta(store, live, a + 2, nowMs);
  assert.equal(eta.etaMs, israelMidnightMs(DATE) + store.stDeparture[a + 2] * 1000);
  assert.equal(eta.fields.source, 'schedule');
});

test('the planner boards a late bus that is still coming and skips one that left early', { skip }, () => {
  const store = sampleStore();
  const planner = new JourneyPlanner(store);
  const trip = pickTrip(store, 10 * HOUR);
  const a = store.tripStopStart[trip];
  const end = store.tripStopStart[trip + 1] - 1;
  const board = a + 1;
  const stopOf = (row) => store.stopObject(store.stStopIdx[row]);
  const from = { lat: stopOf(board).lat, lon: stopOf(board).lon };
  const to = { lat: stopOf(end).lat, lon: stopOf(end).lon };
  const dep = store.stDeparture[board];
  const dow = dowOfDateInt(DATE);
  const ridesTrip = (res) =>
    res.journeys.some((j) => j.legs.some((l) => l.mode === 'transit' && l.tripIndex === trip));

  // Two minutes after the timetable time. Timetable only: that bus is gone.
  const query = { from, to, dateInt: DATE, dow, secondsSinceMidnight: dep + 120 };
  assert.equal(ridesTrip(planner.plan(query)), false);

  // Live: the bus is 6 minutes late and still one stop away, so it can be caught.
  const late = vehicleAt(store, trip, a, 360);
  late.v.distM = store.stDist[a] + 60; // just left the first stop
  const lateTrips = buildLiveTrips(store, [late.v]);
  const lateDelay = lateTrips.get(trip).delaySec;
  assert.ok(lateDelay > 300);
  const res = planner.plan({ ...query, live: { trips: lateTrips, nowMs: late.nowMs } });
  assert.equal(ridesTrip(res), true);
  const j = res.journeys.find((x) => x.legs.some((l) => l.tripIndex === trip));
  const leg = j.legs.find((l) => l.tripIndex === trip);
  // Times in the answer stay the timetable's; the lateness is noted beside them.
  assert.equal(leg.departure, dep);
  assert.equal(leg.lateSec, lateDelay);

  // Live: the bus already drove past the boarding stop, minutes ahead of time.
  const early = vehicleAt(store, trip, board + 1, -200);
  const earlyTrips = buildLiveTrips(store, [early.v]);
  const before = { ...query, secondsSinceMidnight: dep - 60 };
  assert.equal(ridesTrip(planner.plan(before)), true);
  assert.equal(ridesTrip(planner.plan({ ...before, live: { trips: earlyTrips, nowMs: early.nowMs } })), false);
});

test('the planner keeps an early bus still on its way that the rider misses by a minute', { skip }, () => {
  const store = sampleStore();
  const planner = new JourneyPlanner(store);
  const trip = pickTrip(store, 10 * HOUR);
  const a = store.tripStopStart[trip];
  const end = store.tripStopStart[trip + 1] - 1;
  const board = a + 2;
  const stopOf = (row) => store.stopObject(store.stStopIdx[row]);
  const from = { lat: stopOf(board).lat, lon: stopOf(board).lon };
  const to = { lat: stopOf(end).lat, lon: stopOf(end).lon };
  const dep = store.stDeparture[board];
  const dow = dowOfDateInt(DATE);
  const ridesTrip = (res) =>
    res.journeys.some((j) => j.legs.some((l) => l.mode === 'transit' && l.tripIndex === trip));

  // 3 min early, just past the stop before the boarding stop: projected at dep - 180.
  const early = vehicleAt(store, trip, a + 1, -180, { ageSec: 0 });
  early.v.distM = store.stDist[a + 1] + 10;
  const trips = buildLiveTrips(store, [early.v]);
  assert.ok(trips.get(trip).delaySec < -150);
  const live = { trips, nowMs: early.nowMs };
  // Rider reaches the stop a minute after the projection: still offered.
  const soon = { from, to, dateInt: DATE, dow, secondsSinceMidnight: dep - 120 };
  assert.equal(ridesTrip(planner.plan({ ...soon, live })), true);
  // Five minutes after it: gone.
  const late = { ...soon, secondsSinceMidnight: dep + 120 };
  assert.equal(ridesTrip(planner.plan({ ...late, live })), false);
});
