import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vehicleKeyMatcher } from './vehicleKeys.js';

test('route id, operator-scoped and bare keys', () => {
  const m = vehicleKeyMatcher(['id:12345|19', '5|18', '184 Dan']);
  assert.equal(m({ routeId: '12345', lineName: '19', operatorRef: '3' }), true);
  assert.equal(m({ routeId: '999', lineName: '18', operatorRef: '5' }), true);
  assert.equal(m({ routeId: '999', lineName: '18', operatorRef: '3' }), false);
  assert.equal(m({ routeId: '998', lineName: '184', operatorRef: '5' }), true);
  assert.equal(m({ routeId: '997', lineName: '1845', operatorRef: '5' }), false);
});

test('a tram matches only by route id', () => {
  const m = vehicleKeyMatcher(['1', 'id:777|1']);
  assert.equal(m({ routeId: '555', lineName: '1', operatorRef: '22', mode: 'tram' }), false);
  assert.equal(m({ routeId: '777', lineName: '1', operatorRef: '22', mode: 'tram' }), true);
});
