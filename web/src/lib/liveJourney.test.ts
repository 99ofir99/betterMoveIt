import { describe, expect, it } from 'vitest';
import type { Journey, TransitLeg, TripLive, WalkLeg } from '../types';
import { legBoardingEta, busesAfterPlanned } from './boardingEta';
import { journeyHasDeparted } from './journeyStale';
import { liveJourney, scheduledLeg, withLegLive } from './liveJourney';

const H = 3600;

function ride(trip: number, departure: number, arrival: number): TransitLeg {
  return {
    mode: 'transit',
    route: { index: trip, shortName: String(trip), displayName: String(trip) },
    headsign: 'x',
    fromName: 'A',
    toName: 'B',
    from: { lat: 32, lon: 34.8 },
    to: { lat: 32.01, lon: 34.8 },
    departure,
    arrival,
    durationSec: arrival - departure,
    tripIndex: trip,
    intermediateStops: [{ name: 'mid', lat: 32.005, lon: 34.8, arrival: departure + 120, departure: departure + 120 }],
  } as unknown as TransitLeg;
}

const walk = (sec: number): WalkLeg =>
  ({ mode: 'walk', fromName: 'a', toName: 'b', from: { lat: 0, lon: 0 }, to: { lat: 0, lon: 0 }, distanceM: sec, durationSec: sec }) as WalkLeg;

function journey(...legs: Journey['legs']): Journey {
  const rides = legs.filter((l): l is TransitLeg => l.mode === 'transit');
  const depart = rides[0].departure - 300;
  const arrive = rides[rides.length - 1].arrival + 120;
  return { legs, departSeconds: depart, arrivalSeconds: arrive, durationSec: arrive - depart, transfers: rides.length - 1 } as unknown as Journey;
}

const live = (trip: number, delaySec: number, extra: Partial<TripLive> = {}): TripLive => ({
  trip,
  at: 0,
  live: true,
  passed: false,
  delaySec,
  confidence: 'high',
  source: 'live',
  ...extra,
});

describe('withLegLive', () => {
  it('moves boarding, every stop and getting off by the same delay', () => {
    const leg = ride(7, 10 * H, 10 * H + 600);
    const out = withLegLive(leg, live(7, 240));
    expect(out.departure).toBe(10 * H + 240);
    expect(out.arrival).toBe(10 * H + 840);
    expect(out.intermediateStops?.[0].arrival).toBe(10 * H + 360);
    expect(out.scheduledDeparture).toBe(10 * H);
    expect(out.live?.delaySec).toBe(240);
  });

  it('is not applied twice and can be undone', () => {
    const leg = ride(7, 10 * H, 10 * H + 600);
    const once = withLegLive(leg, live(7, 240));
    const twice = withLegLive(once, live(7, 300));
    expect(twice.departure).toBe(10 * H + 300);
    expect(scheduledLeg(twice).departure).toBe(10 * H);
    expect(scheduledLeg(twice).intermediateStops?.[0].arrival).toBe(10 * H + 120);
    // Live data gone (stale): back to the timetable.
    expect(withLegLive(twice, undefined).departure).toBe(10 * H);
    expect(withLegLive(twice, undefined).live).toBeUndefined();
  });
});

describe('liveJourney', () => {
  const a = ride(1, 10 * H, 10 * H + 600);
  const b = ride(2, 10 * H + 900, 10 * H + 1500);
  const planned = journey(walk(240), a, walk(60), b, walk(120));

  it('leaves with the first ride and arrives with the last', () => {
    const get = (leg: TransitLeg) => (leg.tripIndex === 1 ? live(1, 180) : live(2, 420));
    const out = liveJourney(planned, get);
    expect(out.departSeconds).toBe(planned.departSeconds + 180);
    expect(out.arrivalSeconds).toBe(planned.arrivalSeconds + 420);
    expect(out.durationSec).toBe(planned.durationSec + 240);
    expect(out.scheduledArrivalSeconds).toBe(planned.arrivalSeconds);
  });

  it('returns the planned journey itself when nothing is tracked', () => {
    expect(liveJourney(planned, () => undefined)).toBe(planned);
  });

  it('flags a connection the late first bus will miss', () => {
    const get = (leg: TransitLeg) => (leg.tripIndex === 1 ? live(1, 600) : undefined);
    const out = liveJourney(planned, get);
    const second = out.legs[3] as TransitLeg;
    expect(second.connectionAtRisk).toBe(true);
    // Both late by the same amount: the connection holds.
    const ok = liveJourney(planned, (leg) => live(leg.tripIndex as number, 600));
    expect((ok.legs[3] as TransitLeg).connectionAtRisk).toBeUndefined();
  });
});

describe('legBoardingEta', () => {
  const leg = ride(7, 10 * H, 10 * H + 600);

  it('a late bus is still coming after its timetable time', () => {
    const now = 10 * H + 120; // two minutes after the timetable time
    expect(legBoardingEta(leg, now).departed).toBe(true);
    const late = withLegLive(leg, live(7, 360));
    const eta = legBoardingEta(late, now);
    expect(eta.departed).toBeUndefined();
    expect(eta.minutes).toBe(4);
    expect(eta.live).toBe(true);
    // The same journey is not "departed" for the auto-replan either.
    expect(journeyHasDeparted(journey(walk(60), late), now)).toBe(false);
  });

  it('a bus that left early is gone before its timetable time', () => {
    const now = 10 * H - 120;
    const gone = withLegLive(leg, live(7, -200, { passed: true }));
    expect(legBoardingEta(gone, now).departed).toBe(true);
    expect(journeyHasDeparted(journey(walk(60), gone), now)).toBe(true);
  });
});

describe('busesAfterPlanned', () => {
  it('lists the next buses of the line without repeating the planned one', () => {
    const route = { index: 7, shortName: '7', displayName: '7' };
    const groups = [
      {
        route,
        headsign: 'x',
        direction: 0,
        siri: false,
        next: [
          { minutes: 4, departure: 100, tripId: 11, live: true },
          { minutes: 16, departure: 200, tripId: 12, live: false },
          { minutes: 31, departure: 300, tripId: 13, live: false },
        ],
      },
    ];
    const out = busesAfterPlanned(groups as never, [route as never], 11, 2);
    expect(out.map((e) => e.minutes).slice(0, 2)).toEqual([16, 31]);
  });
});
