import { describe, expect, it } from 'vitest';
import { rideStops, stopArrivalEta } from './stopArrivalEta';
import type { TransitLeg } from '../types';

const leg = {
  mode: 'transit',
  route: { shortName: '5', displayName: '5', typeName: 'bus', color: null },
  headsign: 'North',
  fromName: 'A',
  toName: 'C',
  from: { lat: 32, lon: 34, stopId: 'a' },
  to: { lat: 32.02, lon: 34, stopId: 'c' },
  departure: 36000,
  arrival: 36600,
  durationSec: 600,
  intermediateStops: [
    { id: 'b', name: 'B', arrival: 36300, departure: 36300, lat: 32.01, lon: 34 },
    { id: 'x', name: 'No coords', arrival: 36400, departure: 36400 },
  ],
} as unknown as TransitLeg;

describe('rideStops', () => {
  it('lists board, middle stops with coordinates, and alight', () => {
    expect(rideStops(leg).map((s) => `${s.id}:${s.kind}`)).toEqual(['a:board', 'b:middle', 'c:alight']);
  });
});

describe('stopArrivalEta', () => {
  it('carries a live delay from the boarding stop down the line', () => {
    // Bus planned 10:00, live says it leaves in 13 min at 09:50 → 3 min late.
    const eta = stopArrivalEta(leg, 36300, { minutes: 13, departure: 36000, live: true, confidence: 'medium', source: 'live' }, 35400);
    expect(eta.minutes).toBe(18);
    expect(eta.confidence).toBe('medium');
    expect(eta.clockSec).toBe(35400 + 18 * 60);
  });

  it('uses the timetable clock when there is no live signal', () => {
    const eta = stopArrivalEta(leg, 36600, { minutes: 10, departure: 36000, live: false, confidence: 'none', source: 'schedule' }, 35400);
    expect(eta.minutes).toBe(20);
    expect(eta.confidence).toBe('none');
    expect(eta.clockSec).toBe(36600);
  });

  it('marks stops the bus already passed once the ride has left', () => {
    const departed = { minutes: 0, departure: 36000, live: false, departed: true };
    expect(stopArrivalEta(leg, 36000, departed, 36400).passed).toBe(true);
    const ahead = stopArrivalEta(leg, 36600, departed, 36400);
    expect(ahead.passed).toBe(false);
    expect(ahead.minutes).toBe(3);
  });
});
