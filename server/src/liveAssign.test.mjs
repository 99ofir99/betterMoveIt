import test from 'node:test';
import assert from 'node:assert/strict';
import { applyVehicleEtas, israelSecondsOfDay } from './vehicleEta.js';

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
const bus = (id, dLat) => ({ vehicleId: id, lineName: '500', operatorRef: '3', lat: 32.0 + dLat, lon: 34.8, speed: 25, timestamp: now - 120_000 });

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
