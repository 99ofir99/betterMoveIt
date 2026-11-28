import { describe, expect, it } from 'vitest';
import type { Journey, TransitLeg, WalkLeg } from '../types';
import {
  buildNextAction,
  computeLegProgress,
  journeyRelativeNow,
  resolveActiveLeg,
} from './tripGuidance';

const ORIGIN = { lat: 32.08, lon: 34.78 };
const STOP = { lat: 32.09, lon: 34.79 };
const DEST = { lat: 32.1, lon: 34.8 };

function walk(partial: Partial<WalkLeg> & Pick<WalkLeg, 'durationSec' | 'distanceM'>): WalkLeg {
  return {
    mode: 'walk',
    from: ORIGIN,
    to: STOP,
    fromName: 'Home',
    toName: 'Bus stop',
    ...partial,
  };
}

function bus(partial: Partial<TransitLeg> = {}): TransitLeg {
  return {
    mode: 'transit',
    route: {
      index: 1,
      shortName: '5',
      displayName: '5',
      longName: '5',
      type: 3,
      typeName: 'bus',
      color: '#00f',
      agency: 'test',
    },
    headsign: 'North',
    fromName: 'Bus stop',
    toName: 'Destination',
    from: { ...STOP, stopId: 'a' },
    to: { ...DEST, stopId: 'b' },
    departure: 8 * 3600,
    arrival: 8 * 3600 + 20 * 60,
    durationSec: 20 * 60,
    intermediateStops: [],
    ...partial,
  };
}

/** Tomorrow-morning itinerary: walk then bus (`nextDay` — stable without wall-clock dates). */
function tomorrowMorningJourney(): Journey {
  const depart = 8 * 3600 - 8 * 60;
  const arrival = 8 * 3600 + 20 * 60;
  return {
    legs: [
      walk({ durationSec: 8 * 60, distanceM: 500, from: ORIGIN, to: STOP }),
      { ...bus(), nextDay: true },
    ],
    departSeconds: depart,
    arrivalSeconds: arrival,
    durationSec: arrival - depart,
    transfers: 0,
    walkMeters: 500,
    nextDay: true,
  };
}

function todayMorningJourney(): Journey {
  const j = tomorrowMorningJourney();
  return {
    ...j,
    nextDay: false,
    legs: j.legs.map((l) => (l.mode === 'transit' ? { ...l, nextDay: false } : l)),
  };
}

describe('journeyRelativeNow', () => {
  it('shifts now back by a full day for tomorrow journeys', () => {
    const j = tomorrowMorningJourney();
    // 22:00 today → relative −2h so 08:00 schedule is still ahead.
    expect(journeyRelativeNow(j, 22 * 3600)).toBe(22 * 3600 - 86400);
  });

  it('leaves today journeys unchanged', () => {
    expect(journeyRelativeNow(todayMorningJourney(), 22 * 3600)).toBe(22 * 3600);
  });
});

describe('resolveActiveLeg — future service day', () => {
  it('does not mark a tomorrow-morning trip as done when started in the evening', () => {
    const j = tomorrowMorningJourney();
    const evening = 22 * 3600;
    const { phase, legIndex } = resolveActiveLeg(j, 0, ORIGIN, evening);
    expect(phase).not.toBe('done');
    expect(legIndex).toBe(0);
    expect(phase).toBe('walking');
  });

  it('still marks arrived when the rider is at the destination by GPS', () => {
    const j = tomorrowMorningJourney();
    // Single walk to dest so GPS geofence on last leg can fire.
    const walkOnly: Journey = {
      ...j,
      legs: [
        walk({
          durationSec: 600,
          distanceM: 400,
          from: ORIGIN,
          to: DEST,
          toName: 'Office',
        }),
      ],
      arrivalSeconds: j.departSeconds + 600,
      durationSec: 600,
    };
    const { phase } = resolveActiveLeg(walkOnly, 0, DEST, 22 * 3600);
    expect(phase).toBe('done');
  });

  it('waits for a tomorrow bus when already at the stop before departure', () => {
    const j = tomorrowMorningJourney();
    const transitOnly: Journey = {
      ...j,
      legs: [j.legs[1]!],
      departSeconds: (j.legs[1] as TransitLeg).departure,
      durationSec: (j.legs[1] as TransitLeg).durationSec,
      walkMeters: 0,
    };
    const { phase } = resolveActiveLeg(transitOnly, 0, STOP, 22 * 3600);
    expect(phase).toBe('waiting');
  });

  it('advances a same-day trip past finished legs by schedule', () => {
    // 09:00 — walk + bus both finished → done.
    const { phase } = resolveActiveLeg(todayMorningJourney(), 0, null, 9 * 3600);
    expect(phase).toBe('done');
  });
});

describe('buildNextAction / progress for tomorrow', () => {
  it('shows a positive wait countdown for tomorrow departures', () => {
    const j = tomorrowMorningJourney();
    const transitOnly: Journey = {
      ...j,
      legs: [j.legs[1]!],
      departSeconds: (j.legs[1] as TransitLeg).departure,
      durationSec: (j.legs[1] as TransitLeg).durationSec,
      walkMeters: 0,
    };
    const action = buildNextAction(transitOnly, 0, 'waiting', 22 * 3600);
    expect(action.countdownSec).toBeGreaterThan(8 * 3600);
  });

  it('keeps schedule progress at 0 before the trip starts', () => {
    const j = tomorrowMorningJourney();
    expect(computeLegProgress(j, 0, null, 22 * 3600)).toBe(0);
  });
});
