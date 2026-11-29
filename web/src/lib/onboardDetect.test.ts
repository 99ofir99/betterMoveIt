import { describe, expect, it } from 'vitest';
import type { Journey, TransitLeg, WalkLeg } from '../types';
import {
  confirmsOnboard,
  findOnRouteLeg,
  gpsStopCursor,
  projectOnPolyline,
  pushSample,
} from './onboardDetect';
import { buildNextAction, computeLegProgress, resolveActiveLeg } from './tripGuidance';

// Bus runs north along lon 34.8 from lat 32.00 to 32.05 (~5.5 km), a stop every ~555 m.
const LON = 34.8;
const stops = Array.from({ length: 11 }, (_, i) => ({
  id: `s${i}`,
  name: `Stop ${i}`,
  lat: 32 + i * 0.005,
  lon: LON,
  arrival: 9 * 3600 + i * 120,
  departure: 9 * 3600 + i * 120,
}));
const HOME = { lat: 31.998, lon: 34.795 };
const DEST = { lat: 32.0505, lon: 34.802 };

function journey(): Journey {
  const walkIn: WalkLeg = {
    mode: 'walk',
    from: HOME,
    to: { lat: 32, lon: LON },
    fromName: 'Home',
    toName: 'Stop 0',
    distanceM: 500,
    durationSec: 400,
  };
  const ride: TransitLeg = {
    mode: 'transit',
    route: {
      index: 7,
      shortName: '506',
      displayName: '506',
      longName: '506',
      type: 3,
      typeName: 'bus',
      color: '#00f',
      agency: 'test',
    },
    headsign: 'Tel Aviv',
    fromName: 'Stop 0',
    toName: 'Stop 10',
    from: { lat: 32, lon: LON, stopId: 's0' },
    to: { lat: 32.05, lon: LON, stopId: 's10' },
    departure: 9 * 3600,
    arrival: 9 * 3600 + 1200,
    durationSec: 1200,
    intermediateStops: stops,
    geometry: [
      [32, LON],
      [32.05, LON],
    ],
  };
  const walkOut: WalkLeg = {
    mode: 'walk',
    from: { lat: 32.05, lon: LON },
    to: DEST,
    fromName: 'Stop 10',
    toName: 'Office',
    distanceM: 200,
    durationSec: 150,
  };
  return {
    legs: [walkIn, ride, walkOut],
    departSeconds: 9 * 3600 - 400,
    arrivalSeconds: 9 * 3600 + 1350,
    durationSec: 1750,
    transfers: 0,
    walkMeters: 700,
  };
}

// 08:30 — half an hour before the planned bus: timetable alone says "walk / wait".
const EARLY = 8 * 3600 + 30 * 60;
const MID_RIDE = { lat: 32.0225, lon: LON + 0.0001 }; // between stops 4 and 5

describe('projectOnPolyline', () => {
  it('measures distance along and off the line', () => {
    const p = projectOnPolyline({ lat: 32.01, lon: LON + 0.0003 }, [
      [32, LON],
      [32.05, LON],
    ])!;
    expect(p.distM).toBeGreaterThan(20);
    expect(p.distM).toBeLessThan(35);
    expect(p.alongM).toBeGreaterThan(1100);
    expect(p.alongM).toBeLessThan(1120);
  });
});

describe('onboard detection', () => {
  it('finds the bus leg when GPS is on its route between stops', () => {
    const fix = findOnRouteLeg(journey(), 0, MID_RIDE)!;
    expect(fix.legIndex).toBe(1);
    expect(fix.fraction).toBeGreaterThan(0.4);
    expect(fix.fraction).toBeLessThan(0.5);
  });

  it('ignores positions off the route or at the boarding stop', () => {
    expect(findOnRouteLeg(journey(), 0, { lat: 32.02, lon: LON + 0.01 })).toBeNull();
    expect(findOnRouteLeg(journey(), 0, { lat: 32.0003, lon: LON })).toBeNull();
  });

  it('trusts one fix far past the boarding stop', () => {
    const j = journey();
    const fix = findOnRouteLeg(j, 0, MID_RIDE)!;
    expect(confirmsOnboard(j, 0, fix, MID_RIDE, [], Date.now())).toBe(true);
  });

  it('near the stop, needs vehicle speed — walking pace is not enough', () => {
    const j = journey();
    const near = { lat: 32.0015, lon: LON }; // ~165 m past the stop
    const fix = findOnRouteLeg(j, 0, near)!;
    const now = 1_000_000;
    expect(confirmsOnboard(j, 0, fix, near, [], now)).toBe(false);
    // 10 s ago, 15 m back: walking.
    const walking = pushSample([], { legIndex: 1, alongM: fix.alongM - 15, at: now - 10_000 });
    expect(confirmsOnboard(j, 0, fix, near, walking, now)).toBe(false);
    // 10 s ago, 100 m back: a bus.
    const riding = pushSample([], { legIndex: 1, alongM: fix.alongM - 100, at: now - 10_000 });
    expect(confirmsOnboard(j, 0, fix, near, riding, now)).toBe(true);
  });

  it('does not count someone walking along the walk path to the stop', () => {
    const j = journey();
    // Walk leg that runs along the bus route (rider lives past the stop and walks back).
    (j.legs[0] as WalkLeg).from = { lat: 32.006, lon: LON };
    const onWalk = { lat: 32.004, lon: LON };
    const fix = findOnRouteLeg(j, 0, onWalk)!;
    expect(fix).not.toBeNull();
    expect(confirmsOnboard(j, 0, fix, onWalk, [], Date.now())).toBe(false);
  });

  it('places the rider between the right stops', () => {
    const leg = journey().legs[1] as TransitLeg;
    expect(gpsStopCursor(leg, MID_RIDE)).toBe(4);
    expect(gpsStopCursor(leg, { lat: 32.0248, lon: LON })).toBe(5); // pulling into stop 5
  });
});

describe('guidance once boarded', () => {
  it('without detection, the timetable still says walk to the stop', () => {
    const r = resolveActiveLeg(journey(), 0, MID_RIDE, EARLY);
    expect(r).toEqual({ legIndex: 0, phase: 'walking' });
  });

  it('jumps to the bus leg as onboard, with stops counted from GPS', () => {
    const j = journey();
    const r = resolveActiveLeg(j, 0, MID_RIDE, EARLY, 1);
    expect(r).toEqual({ legIndex: 1, phase: 'onboard' });
    const prog = computeLegProgress(j, 1, MID_RIDE, EARLY);
    const action = buildNextAction(j, 1, r.phase, EARLY, prog, MID_RIDE, true);
    expect(action.stopsToAlight).toBe(6);
    expect(action.title).toBe('Stop 10');
    // ~55% of a 20 min ride left, not 50 min until the planned bus arrives.
    expect(action.countdownSec).toBeGreaterThan(600);
    expect(action.countdownSec).toBeLessThan(700);
  });

  it('a later bus than planned is not skipped by the timetable', () => {
    const late = 10 * 3600; // planned ride ended at 09:20
    const r = resolveActiveLeg(journey(), 0, MID_RIDE, late, 1);
    expect(r).toEqual({ legIndex: 1, phase: 'onboard' });
  });

  it('says get off when the next stop is the alight stop', () => {
    const pos = { lat: 32.046, lon: LON };
    const r = resolveActiveLeg(journey(), 1, pos, EARLY, 1);
    expect(r.phase).toBe('alight');
  });

  it('moves on to the walk after reaching the alight stop', () => {
    const r = resolveActiveLeg(journey(), 1, { lat: 32.05, lon: LON }, EARLY, 1);
    expect(r).toEqual({ legIndex: 2, phase: 'walking' });
  });
});
