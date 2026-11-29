import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyVehicleEtas,
  israelSecondsOfDay,
  isPrematureStationaryEta,
  isVehicleStationary,
} from './vehicleEta.js';

const stop = { lat: 32.0, lon: 34.8, code: '32760' };
const route = (index) => ({ index, id: String(index), shortName: '500', displayName: '500', agencyId: '3', type: 3, typeName: 'bus' });
const row = (index, minutes) => ({
  route: route(index),
  headsign: 'תל אביב',
  direction: 0,
  next: [{ minutes, departure: 0, confidence: 'none', live: false }],
});
const now = Date.parse('2026-11-28T21:10:00Z');
// ~300 m north of the stop → about 1 minute away.
const bus = (id, dLat, speed = 25) => ({
  vehicleId: id,
  lineName: '500',
  operatorRef: '3',
  lat: 32.0 + dLat,
  lon: 34.8,
  speed,
  timestamp: now - 120_000,
});

test('one bus shows on one route variant only', () => {
  const board = { departures: [row(1, 3), row(2, 25), row(3, 40)] };
  applyVehicleEtas(board, stop, [bus('A', 0.003)], () => '', null, now);
  const live = board.departures.filter((g) => g.next[0].live);
  assert.equal(live.length, 1);
  assert.equal(live[0].route.index, 1);
  assert.equal(board.departures[1].next[0].minutes, 25);
  assert.equal(board.departures[2].next[0].minutes, 40);
});

test('two buses go to two variants, closest schedule first', () => {
  const board = { departures: [row(1, 2), row(2, 9)] };
  applyVehicleEtas(board, stop, [bus('A', 0.003), bus('B', 0.03)], () => '', null, now);
  assert.equal(board.departures[0].next[0].vehicleId, 'A');
  assert.equal(board.departures[1].next[0].vehicleId, 'B');
});

test('bus already shown by SIRI is not reused', () => {
  const board = { departures: [row(1, 1), row(2, 3)] };
  board.departures[0].next[0] = { minutes: 1, departure: 0, confidence: 'high', live: true, vehicleId: 'A', signalAgeSec: 10 };
  applyVehicleEtas(board, stop, [bus('A', 0.003)], () => '', null, now);
  assert.notEqual(board.departures[1].next[0].vehicleId, 'A');
  assert.equal(board.departures[1].next[0].minutes, 3);
});

test('departure clock is Israel time, not server time', () => {
  assert.equal(israelSecondsOfDay(new Date('2026-11-28T21:11:00Z')), 23 * 3600 + 11 * 60);
});

test('stationary detection ignores missing velocity', () => {
  assert.equal(isVehicleStationary({ speed: 0 }), true);
  assert.equal(isVehicleStationary({ speed: 2 }), true);
  assert.equal(isVehicleStationary({ speed: 12 }), false);
  assert.equal(isVehicleStationary({}), false);
});

test('premature stationary ETA is schedule-early crow-flies only', () => {
  assert.equal(
    isPrematureStationaryEta(10, { minutes: 3, vehicle: { speed: 0 } }),
    true
  );
  assert.equal(
    isPrematureStationaryEta(10, { minutes: 3, vehicle: { speed: 25 } }),
    false
  );
  assert.equal(
    isPrematureStationaryEta(10, { minutes: 9, vehicle: { speed: 0 } }),
    false
  );
});

test('parked bus near the stop keeps the timetable until it rolls', () => {
  // ~1.25 km → crow-flies ~3 min at the default 25 km/h fallback used when speed is 0.
  const board = { departures: [row(1, 10)] };
  applyVehicleEtas(board, stop, [bus('A', 0.011, 0)], () => '', null, now);
  const next = board.departures[0].next[0];
  assert.equal(next.minutes, 10);
  assert.equal(next.live, false);
  assert.equal(next.confidence, 'none');
  assert.equal(next.vehicleId, 'A');
});

test('moving bus still replaces schedule with live ETA', () => {
  const board = { departures: [row(1, 10)] };
  applyVehicleEtas(board, stop, [bus('A', 0.003, 25)], () => '', null, now);
  const next = board.departures[0].next[0];
  assert.ok(next.minutes < 10);
  assert.equal(next.live, true);
  assert.equal(next.vehicleId, 'A');
});
