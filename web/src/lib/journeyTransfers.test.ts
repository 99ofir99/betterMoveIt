import { describe, expect, it } from 'vitest';
import { journeyTransfers, transferAlightLegs } from './journeyTransfers';
import type { Leg, TransitLeg } from '../types';

function ride(short: string, from: [number, number, string], to: [number, number, string]): TransitLeg {
  return {
    mode: 'transit',
    route: { shortName: short, typeName: 'bus' } as TransitLeg['route'],
    headsign: '',
    fromName: `S${from[2]}`,
    toName: `S${to[2]}`,
    from: { lat: from[0], lon: from[1], stopId: from[2] },
    to: { lat: to[0], lon: to[1], stopId: to[2] },
    departure: 0,
    arrival: 0,
    durationSec: 0,
    intermediateStops: [],
  };
}

describe('journeyTransfers', () => {
  it('returns nothing for a single ride', () => {
    const legs: Leg[] = [{ mode: 'walk', distanceM: 100, durationSec: 60 }, ride('1', [32, 34, 'a'], [32.01, 34, 'b'])];
    expect(journeyTransfers(legs)).toEqual([]);
  });

  it('finds a same-stop change', () => {
    const legs: Leg[] = [ride('1', [32, 34, 'a'], [32.01, 34, 'b']), ride('5', [32.01, 34, 'b'], [32.02, 34, 'c'])];
    const [x] = journeyTransfers(legs);
    expect(x).toMatchObject({ fromLegIndex: 0, toLegIndex: 1, sameSpot: true, walkM: 0 });
    expect(x!.alight.name).toBe('Sb');
  });

  it('adds up the walk between rides and flags a separate boarding spot', () => {
    const legs: Leg[] = [
      { mode: 'walk', distanceM: 50, durationSec: 40 },
      ride('1', [32, 34, 'a'], [32.01, 34, 'b']),
      { mode: 'walk', distanceM: 220, durationSec: 180 },
      ride('R1', [32.012, 34, 'x'], [32.03, 34, 'y']),
      ride('5', [32.03, 34, 'y'], [32.04, 34, 'z']),
    ];
    const xs = journeyTransfers(legs);
    expect(xs).toHaveLength(2);
    expect(xs[0]).toMatchObject({ fromLegIndex: 1, toLegIndex: 3, walkM: 220, sameSpot: false });
    expect(xs[1]).toMatchObject({ fromLegIndex: 3, toLegIndex: 4, walkM: 0, sameSpot: true });
    expect([...transferAlightLegs(legs).keys()]).toEqual([1, 3]);
  });
});
