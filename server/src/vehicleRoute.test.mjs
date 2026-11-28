import { test } from 'node:test';
import assert from 'node:assert/strict';
import { locateOnShape, splitShape, vehicleRoute } from './vehicleRoute.js';

const east = [[32.0, 34.0], [32.0, 34.01], [32.0, 34.02]];

test('locateOnShape projects onto the nearest segment', () => {
  const at = locateOnShape(east, 32.0002, 34.015);
  assert.equal(at.segment, 1);
  assert.ok(Math.abs(at.frac - 0.5) < 0.01);
  assert.ok(at.distM < 30);
  assert.ok(Math.abs(at.heading - 90) < 1);
});

test('splitShape cuts at the bus', () => {
  const at = locateOnShape(east, 32.0, 34.005);
  const { traveled, ahead } = splitShape(east, at);
  assert.equal(traveled.length, 2);
  assert.equal(ahead.length, 3);
  assert.deepEqual(traveled.at(-1), ahead[0]);
});

function fakeStore() {
  const west = [...east].reverse();
  const stopsE = [{ id: 'a', lat: 32, lon: 34 }, { id: 'b', lat: 32, lon: 34.01 }, { id: 'c', lat: 32, lon: 34.02 }];
  return {
    routeCount: 2,
    routeShortName: ['5', '5'],
    routeAgency: ['3', '3'],
    routeDirections: () => [{ direction: 0 }],
    routeDetail: (r) => ({
      line: { shortName: '5', index: r },
      headsign: r === 0 ? 'East' : 'West',
      direction: 0,
      geometry: r === 0 ? east : west,
      stops: r === 0 ? stopsE : [...stopsE].reverse(),
    }),
  };
}

test('vehicleRoute picks the direction the bus is heading and marks passed stops', () => {
  const eastBound = vehicleRoute(fakeStore(), { line: '5', agency: '3', lat: 32.0, lon: 34.012, bearing: 88 });
  assert.equal(eastBound.headsign, 'East');
  assert.deepEqual(eastBound.stops.map((s) => s.passed), [true, true, false]);
  const westBound = vehicleRoute(fakeStore(), { line: '5', agency: '3', lat: 32.0, lon: 34.012, bearing: 270 });
  assert.equal(westBound.headsign, 'West');
  assert.deepEqual(westBound.stops.map((s) => s.passed), [true, false, false]);
});

test('vehicleRoute gives up when no shape is near', () => {
  assert.equal(vehicleRoute(fakeStore(), { line: '5', lat: 31.5, lon: 34.5 }), null);
  assert.equal(vehicleRoute(fakeStore(), { line: '7', lat: 32, lon: 34.01 }), null);
});
