import { describe, expect, it } from 'vitest';
import { lineOptionsForSlot, narrowAlternatives, nextLineOption } from './lineOptions';
import type { Journey, RouteInfo, TransitLeg } from '../types';

function route(index: number, shortName: string): RouteInfo {
  return { index, shortName, displayName: shortName, longName: shortName, agency: 'a', type: 3, typeName: 'Bus' };
}

function ride(r: RouteInfo, dep: number): TransitLeg {
  return {
    mode: 'transit',
    route: r,
    headsign: 'TA',
    fromName: 'Kikar Shachaf',
    toName: 'Kiryat HaMemshala',
    from: { lat: 0, lon: 0, stopId: 'a' },
    to: { lat: 1, lon: 1, stopId: 'b' },
    departure: dep,
    arrival: dep + 1800,
    durationSec: 1800,
    intermediateStops: [],
  };
}

function trip(rides: TransitLeg[]): Journey {
  const dep = rides[0]!.departure;
  const arr = rides[rides.length - 1]!.arrival;
  return { legs: rides, departSeconds: dep, arrivalSeconds: arr, durationSec: arr - dep, transfers: rides.length - 1, walkMeters: 0 };
}

const r500 = route(1, '500');
const r506 = route(2, '506');
const rR1 = route(3, 'R1');
const rR3 = route(4, 'R3');

describe('lineOptionsForSlot', () => {
  const a = trip([ride(r500, 1000), ride(rR3, 3000)]);
  const b = trip([ride(r506, 1600), ride(rR1, 3600)]);
  const c = trip([ride(r506, 4000), ride(rR1, 6000)]);
  const members = [a, b, c];
  const alts0 = [r500, r506];

  it('lists each bundled line separately with its own times', () => {
    const opts = lineOptionsForSlot(a, members, alts0, 0);
    expect(opts.map((o) => o.route.shortName)).toEqual(['500', '506']);
    expect(opts[0]!.selected).toBe(true);
    expect(opts[0]!.journey).toBe(a);
    expect(opts[1]!.selected).toBe(false);
    expect(opts[1]!.journey).toBe(b); // soonest arrival on 506
    expect(opts[1]!.departures).toEqual([1600, 4000]);
  });

  it('switch goes to the other line and back', () => {
    const next = nextLineOption(lineOptionsForSlot(a, members, alts0, 0));
    expect(next?.journey).toBe(b);
    const back = nextLineOption(lineOptionsForSlot(b, members, alts0, 0));
    expect(back?.journey).toBe(a);
  });

  it('a single line needs no switch', () => {
    expect(lineOptionsForSlot(a, members, [r500], 0)).toEqual([]);
  });

  it('switching the second ride keeps the first line when possible', () => {
    const d = trip([ride(r500, 1000), ride(rR1, 3300)]);
    const opts = lineOptionsForSlot(b, [a, b, c, d], [rR1, rR3], 1);
    // b rides 506 → R1; switching to R3 only has a (500 → R3).
    expect(opts.find((o) => o.route.shortName === 'R3')?.journey).toBe(a);
    const optsA = lineOptionsForSlot(a, [a, b, c, d], [rR1, rR3], 1);
    // From 500 → R3, R1 after the same 500 (d) beats 506 → R1 (b).
    expect(optsA.find((o) => o.route.shortName === 'R1')?.journey).toBe(d);
  });

  it('narrows picked slots to the ridden line', () => {
    expect(narrowAlternatives([alts0, [rR1, rR3]], b, [0])).toEqual([[r506], [rR1, rR3]]);
    expect(narrowAlternatives([alts0], b, [])).toEqual([alts0]);
  });
});
