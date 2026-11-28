import { describe, expect, it } from 'vitest';
import { journeyNearbyStops } from './journeyNearbyStops';
import type { Journey, Stop } from '../types';

const stop = (id: string): Stop => ({ id, name: id, lat: 32, lon: 34.7 });

function journey(legs: any[]): Journey {
  return { legs, departSeconds: 0, arrivalSeconds: 0, durationSec: 0, transfers: 0, walkMeters: 0 } as Journey;
}

const transit = (from: string, inter: string[]) => ({
  mode: 'transit',
  route: {},
  headsign: '',
  fromName: 'Board ' + from,
  toName: '',
  from: { lat: 32.1, lon: 34.8, stopId: from },
  to: { lat: 0, lon: 0 },
  departure: 0,
  arrival: 0,
  durationSec: 0,
  intermediateStops: inter.map((id) => ({ id, name: id, arrival: 0, departure: 0 })),
});

describe('journeyNearbyStops', () => {
  const nearby = [stop('a'), stop('b'), stop('c'), stop('d')];

  it('returns all nearby stops when no journey is shown', () => {
    expect(journeyNearbyStops(null, nearby)).toBe(nearby);
  });

  it('keeps only stops of the first line', () => {
    const j = journey([{ mode: 'walk', distanceM: 0, durationSec: 0 }, transit('b', ['d', 'x']), transit('a', [])]);
    expect(journeyNearbyStops(j, nearby).map((s) => s.id)).toEqual(['b', 'd']);
  });

  it('adds the boarding stop when it is not in the nearby list', () => {
    const j = journey([transit('z', ['c'])]);
    const out = journeyNearbyStops(j, nearby);
    expect(out.map((s) => s.id)).toEqual(['z', 'c']);
    expect(out[0]).toMatchObject({ name: 'Board z', lat: 32.1, lon: 34.8 });
  });

  it('shows no stops for a walk-only route', () => {
    expect(journeyNearbyStops(journey([{ mode: 'walk', distanceM: 0, durationSec: 0 }]), nearby)).toEqual([]);
  });
});
