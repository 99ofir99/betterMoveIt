import test from 'node:test';
import assert from 'node:assert/strict';
import { JourneyPlanner, mergeConsecutiveWalks } from './raptor.js';

/**
 * Minimal in-memory store: stops 0..3 on a street, ~300 m apart. Walking
 * transfers only link neighbours (0↔1↔2), so reaching stop 2 from the origin
 * (which only "sees" stop 0) takes two transfer hops. One bus runs 2 → 3.
 */
function chainStore() {
  const stops = [
    { id: 'A', name: 'A', lat: 32.0, lon: 34.8 },
    { id: 'B', name: 'B', lat: 32.0027, lon: 34.8 },
    { id: 'C', name: 'C', lat: 32.0054, lon: 34.8 },
    { id: 'D', name: 'D', lat: 32.05, lon: 34.8 },
  ];
  // transfers: 0→1, 1→0, 1→2, 2→1 (300 m each)
  const adj = [[1], [0, 2], [1], []];
  const transferStart = new Int32Array(5);
  const tStops = [];
  adj.forEach((n, i) => {
    tStops.push(...n);
    transferStart[i + 1] = transferStart[i] + n.length;
  });
  // one trip: rows 0 (stop 2 dep 08:20) and 1 (stop 3 arr 08:30)
  const dep = 8 * 3600 + 20 * 60;
  const arr = 8 * 3600 + 30 * 60;
  const stopTripStart = new Int32Array([0, 0, 0, 1, 1]); // only stop 2 has a boarding
  return {
    stopCount: 4,
    transferStart,
    transferStop: Int32Array.from(tStops),
    transferDist: Float64Array.from(tStops.map(() => 300)),
    stopTripStart,
    stopTripTrip: Int32Array.from([0]),
    stopTripRow: Int32Array.from([0]),
    stopTripRowAt: (i) => [0][i],
    stopTripDepAt: () => dep,
    lowerBoundStopTrip: (stop, t) => (stop === 2 && t <= dep ? 0 : stopTripStart[stop + 1]),
    tripRoute: Int32Array.from([0]),
    tripService: Int32Array.from([0]),
    tripStopStart: Int32Array.from([0, 2]),
    tripHeadsign: ['D'],
    stArrival: Int32Array.from([dep, arr]),
    stStopIdx: Int32Array.from([2, 3]),
    stopName: stops.map((x) => x.name),
    stopObject: (i) => stops[i],
    routeObject: (idx) => ({ index: idx, displayName: '42', shortName: '42', color: '' }),
  };
}

test('walking to a stop several transfer hops away is one walk leg', () => {
  const s = chainStore();
  const planner = new JourneyPlanner(s);
  const { journey } = planner.planOnce({
    access: [{ stop: 0, distance: 100 }],
    egressByStop: new Map([[3, 60]]),
    destPoint: { lat: 32.0505, lon: 34.8, name: 'Dest' },
    originPoint: { lat: 31.9991, lon: 34.8, name: 'Home' },
    departAt: 8 * 3600,
    activeService: [true],
    s,
  });
  assert.ok(journey, 'expected a journey');
  const modes = journey.legs.map((l) => l.mode);
  assert.deepEqual(modes, ['walk', 'transit', 'walk']);
  const first = journey.legs[0];
  assert.equal(first.fromName, 'Home');
  assert.equal(first.toName, 'C');
  assert.equal(first.distanceM, 700); // 100 access + 300 + 300
  assert.equal(first.durationSec, Math.round(100 / 1.35) + 2 * Math.round(300 / 1.35));
});

test('mergeConsecutiveWalks folds adjacent walks and keeps rides', () => {
  const w = (from, to, m, sec) => ({ mode: 'walk', fromName: from, toName: to, from: { n: from }, to: { n: to }, distanceM: m, durationSec: sec });
  const ride = { mode: 'transit', fromName: 'C', toName: 'D' };
  const out = mergeConsecutiveWalks([w('O', 'A', 100, 70), w('A', 'C', 600, 440), ride, w('D', 'X', 50, 40), w('X', 'Dest', 80, 60)]);
  assert.equal(out.length, 3);
  assert.deepEqual(
    [out[0].fromName, out[0].toName, out[0].distanceM, out[0].durationSec],
    ['O', 'C', 700, 510]
  );
  assert.equal(out[1], ride);
  assert.deepEqual([out[2].fromName, out[2].toName, out[2].distanceM, out[2].durationSec], ['D', 'Dest', 130, 100]);
});

/**
 * Bus 500 runs O → L → K. Bus 193 runs L → K and gets to K a minute before 500 does.
 * The tram leaves from Y, a short walk from K. The rider takes 500 to K, walks to Y
 * and takes the tram: two rides. While the search rides the tram, 193 improves K's
 * label in the same round; the itinerary must still read 500 → walk → tram, not
 * 500 → 193 → walk → tram (which then lost to bus-only options as "2 transfers").
 */
function spliceStore() {
  const stops = [
    { id: 'O', name: 'O', lat: 32.0, lon: 34.9 },
    { id: 'K', name: 'K', lat: 32.06, lon: 34.79 },
    { id: 'Y', name: 'Y', lat: 32.0605, lon: 34.79 },
    { id: 'L', name: 'L', lat: 32.05, lon: 34.81 },
    { id: 'D', name: 'D', lat: 32.09, lon: 34.82 },
  ];
  const h = (hh, mm) => hh * 3600 + mm * 60;
  // trip: [route, [stop, time]...]
  const trips = [
    [0, [[0, h(9, 0)], [3, h(9, 20)], [1, h(9, 30)]]],
    [1, [[3, h(9, 25)], [1, h(9, 29)]]],
    [2, [[2, h(9, 40)], [4, h(9, 50)]]],
  ];
  const tripStopStart = [0];
  const stStopIdx = [];
  const stArrival = [];
  for (const [, rows] of trips) {
    for (const [st, t] of rows) {
      stStopIdx.push(st);
      stArrival.push(t);
    }
    tripStopStart.push(stStopIdx.length);
  }
  // stop → boardings (trip, row) sorted by departure; the last row of a trip boards nobody.
  const boards = stops.map(() => []);
  trips.forEach((_, t) => {
    for (let r = tripStopStart[t]; r < tripStopStart[t + 1] - 1; r++) {
      boards[stStopIdx[r]].push({ trip: t, row: r, dep: stArrival[r] });
    }
  });
  const flat = [];
  const stopTripStart = new Int32Array(stops.length + 1);
  boards.forEach((list, i) => {
    list.sort((a, b) => a.dep - b.dep);
    flat.push(...list);
    stopTripStart[i + 1] = flat.length;
  });
  const transferStart = new Int32Array([0, 0, 1, 2, 2, 2]); // K ↔ Y, 100 m
  const names = ['500', '193', 'R1'];
  return {
    stopCount: stops.length,
    transferStart,
    transferStop: Int32Array.from([2, 1]),
    transferDist: Float64Array.from([100, 100]),
    stopTripStart,
    stopTripTrip: Int32Array.from(flat.map((x) => x.trip)),
    stopTripRow: Int32Array.from(flat.map((x) => x.row)),
    stopTripRowAt: (idx) => flat[idx].row,
    stopTripDepAt: (idx) => flat[idx].dep,
    lowerBoundStopTrip: (stop, t) => {
      for (let i = stopTripStart[stop]; i < stopTripStart[stop + 1]; i++) if (flat[i].dep >= t) return i;
      return stopTripStart[stop + 1];
    },
    tripRoute: Int32Array.from(trips.map((t) => t[0])),
    tripService: Int32Array.from(trips.map(() => 0)),
    tripStopStart: Int32Array.from(tripStopStart),
    tripHeadsign: names,
    stArrival: Int32Array.from(stArrival),
    stDeparture: Int32Array.from(stArrival),
    stStopIdx: Int32Array.from(stStopIdx),
    stopName: stops.map((x) => x.name),
    stopObject: (i) => stops[i],
    routeObject: (idx) => ({ index: idx, displayName: names[idx], shortName: names[idx], color: '' }),
  };
}

test('a faster ride found later in the search does not splice into an itinerary', () => {
  const s = spliceStore();
  const planner = new JourneyPlanner(s);
  const { journey } = planner.planOnce({
    access: [{ stop: 0, distance: 50 }],
    egressByStop: new Map([[4, 60]]),
    destPoint: { lat: 32.0905, lon: 34.82, name: 'Work' },
    originPoint: { lat: 32.0, lon: 34.9005, name: 'Home' },
    departAt: 8 * 3600 + 55 * 60,
    activeService: [true],
    s,
  });
  assert.ok(journey, 'expected a journey');
  const rides = journey.legs.filter((l) => l.mode === 'transit').map((l) => l.route.shortName);
  assert.deepEqual(rides, ['500', 'R1']);
  assert.equal(journey.transfers, 1);
});
