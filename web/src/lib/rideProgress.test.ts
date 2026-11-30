import { describe, expect, it } from 'vitest';
import type { TransitLeg } from '../types';
import {
  buildRideTrack,
  rideStopPosition,
  stepRideTracker,
  timetableAlong,
  type RideFix,
  type RideTrackerState,
} from './rideProgress';

// Bus runs north along lon 34.8, a stop every 0.005° (~557 m), 2 min apart.
const LON = 34.8;
const STEP_M = 0.005 * 111_320;
const T0 = 9 * 3600;

function leg(stopCount = 11, geometry?: [number, number][], stopsAt?: [number, number][]): TransitLeg {
  const pts = stopsAt ?? Array.from({ length: stopCount }, (_, i): [number, number] => [32 + i * 0.005, LON]);
  const stops = pts.map(([lat, lon], i) => ({
    id: `s${i}`,
    name: `Stop ${i}`,
    lat,
    lon,
    arrival: T0 + i * 120,
    departure: T0 + i * 120,
  }));
  return {
    mode: 'transit',
    route: { index: 1, shortName: '500', displayName: '500', typeName: 'bus' },
    headsign: 'North',
    from: { lat: pts[0]![0], lon: pts[0]![1], stopId: 's0' },
    to: { lat: pts[pts.length - 1]![0], lon: pts[pts.length - 1]![1], stopId: `s${pts.length - 1}` },
    fromName: 'Stop 0',
    toName: 'Last',
    departure: T0,
    arrival: T0 + (pts.length - 1) * 120,
    durationSec: (pts.length - 1) * 120,
    intermediateStops: stops,
    geometry: geometry ?? pts,
  } as unknown as TransitLeg;
}

/** A fix `m` metres along the straight test line, `offM` metres east of it. */
function fixAt(m: number, at: number, offM = 0, accuracyM = 10): RideFix {
  return {
    lat: 32 + m / 111_320,
    lon: LON + offM / (111_320 * Math.cos((32 * Math.PI) / 180)),
    at,
    accuracyM,
  };
}

describe('ride track', () => {
  it('places stops along the shape in ride order', () => {
    const track = buildRideTrack(leg())!;
    expect(track.stopAlong).toHaveLength(11);
    track.stopAlong.forEach((a, i) => expect(a).toBeCloseTo(i * STEP_M, 0));
  });

  it('puts stops of an out-and-back street on the right pass', () => {
    // North 1 km, U-turn, back south on the same street, then east.
    const shape: [number, number][] = [
      [32, LON],
      [32.009, LON],
      [32, LON],
      [32, LON + 0.01],
    ];
    const stops: [number, number][] = [
      [32, LON],
      [32.004, LON + 0.0001], // outbound side
      [32.009, LON],
      [32.005, LON - 0.0001], // return side, farther north than the outbound stop
      [32, LON + 0.01],
    ];
    const track = buildRideTrack(leg(5, shape, stops))!;
    const a = track.stopAlong;
    for (let i = 1; i < a.length; i++) expect(a[i]!).toBeGreaterThan(a[i - 1]!);
    expect(a[1]!).toBeCloseTo(0.004 * 111_320, -1);
    expect(a[3]!).toBeCloseTo((0.009 + 0.004) * 111_320, -1);
  });

  it('uses the stops when the shape is one straight segment (rail legs)', () => {
    const l = leg();
    l.geometry = [l.geometry![0]!, l.geometry![10]!];
    l.intermediateStops[5]!.lon = LON + 0.01; // track bends east
    const track = buildRideTrack(l)!;
    expect(track.line).toHaveLength(11);
  });

  it('reports a fractional stop position between stops', () => {
    const track = buildRideTrack(leg())!;
    const p = rideStopPosition(track, 3.4 * STEP_M);
    expect(p.pos).toBeCloseTo(3.4, 2);
    expect(p.cursor).toBe(3);
    expect(p.atStop).toBe(false);
    expect(p.fraction).toBeCloseTo(0.34, 2);
    // Pulling in: within 40 m before the stop counts as at it.
    const near = rideStopPosition(track, 4 * STEP_M - 30);
    expect(near.cursor).toBe(4);
    expect(near.atStop).toBe(true);
    expect(rideStopPosition(track, 99_999).pos).toBe(10);
  });
});

describe('ride tracker', () => {
  const l = leg();
  const track = buildRideTrack(l)!;

  /** Drive `fn(second)` → metres for each second and collect the estimates. */
  function run(
    seconds: number,
    truth: (s: number) => number | null,
    opts: { start?: RideTrackerState | null; clock?: (s: number) => number; base?: number } = {},
  ) {
    let state = opts.start ?? null;
    const out: number[] = [];
    let last: RideFix | null = null;
    const base = opts.base ?? 1_000_000;
    for (let s = 0; s < seconds; s++) {
      const m = truth(s);
      if (m != null) last = fixAt(m, base + s * 1000);
      state = stepRideTracker(state, track, l, last, base + s * 1000, (opts.clock ?? ((x) => T0 + x))(s));
      out.push(state.alongM);
    }
    return { out, state: state! };
  }

  it('moves with the rider between two stops instead of waiting at the last one', () => {
    // 10 m/s through stops 3 → 4 without stopping.
    const { out } = run(50, (s) => 3 * STEP_M + s * 10);
    for (let i = 1; i < out.length; i++) expect(out[i]!).toBeGreaterThan(out[i - 1]!);
    expect(rideStopPosition(track, out[25]!).pos).toBeCloseTo(3 + 250 / STEP_M, 1);
  });

  it('follows the bus even when it runs far off the timetable', () => {
    // 20 min late: the timetable says stop 10, GPS says between stops 1 and 2.
    const { state } = run(10, (s) => 1.5 * STEP_M + s * 5, { clock: (s) => T0 + 1200 + s });
    expect(state.source).toBe('gps');
    expect(rideStopPosition(track, state.alongM).cursor).toBe(1);
  });

  it('never creeps backward on GPS wobble', () => {
    const { out } = run(40, (s) => 2000 + s * 8 + (s % 2 ? -25 : 20));
    for (let i = 1; i < out.length; i++) expect(out[i]!).toBeGreaterThanOrEqual(out[i - 1]!);
  });

  it('ignores a single wild fix, forward or backward', () => {
    const { out } = run(30, (s) => (s === 10 ? 4800 : s === 20 ? 300 : 2000 + s * 8));
    expect(out[10]!).toBeLessThan(2200);
    expect(out[20]!).toBeGreaterThan(2100);
    expect(out[29]!).toBeCloseTo(2000 + 29 * 8, -1);
  });

  it('believes a far leap once several fixes agree (GPS came back after a gap)', () => {
    const a = run(5, (s) => 1000 + s * 8);
    const b = run(6, (s) => 4000 + s * 8, { start: a.state, clock: (s) => T0 + 5 + s, base: 1_005_000 });
    expect(b.out[0]!).toBeLessThan(1200);
    expect(b.out[5]!).toBeGreaterThan(3900);
  });

  it('steps back only after fixes keep saying the rider is behind', () => {
    const a = run(5, (s) => 3000 + s * 8);
    const b = run(15, () => 2500, { start: a.state, clock: (s) => T0 + 5 + s, base: 1_005_000 });
    expect(b.out[3]!).toBeGreaterThan(3000);
    expect(b.out[14]!).toBeCloseTo(2500, -1);
  });

  it('keeps moving at timetable pace when GPS goes quiet or leaves the route', () => {
    const a = run(10, (s) => 2000 + s * 5);
    // Then 60 s of fixes 400 m off the road (detour / bad GPS).
    let state = a.state;
    const out: number[] = [];
    for (let s = 10; s < 70; s++) {
      state = stepRideTracker(state, track, l, fixAt(2045, 1_000_000 + s * 1000, 400), 1_000_000 + s * 1000, T0 + s);
      out.push(state.alongM);
    }
    expect(state.source).toBe('timetable');
    // Timetable pace here is ~4.6 m/s; allow the 8 s it waits before taking over.
    expect(out[59]! - 2045).toBeGreaterThan(200);
    expect(out[59]! - 2045).toBeLessThan(330);
    for (let i = 1; i < out.length; i++) expect(out[i]!).toBeGreaterThanOrEqual(out[i - 1]!);
  });

  it('drops imprecise fixes', () => {
    let state = run(5, (s) => 2000 + s * 8).state;
    state = stepRideTracker(state, track, l, fixAt(2100, 1_006_000, 0, 500), 1_006_000, T0 + 6);
    expect(state.alongM).toBeLessThan(2040);
  });

  it('follows the timetable without GPS', () => {
    const { out } = run(300, () => null);
    expect(out[0]!).toBeCloseTo(0, 0);
    expect(out[299]!).toBeCloseTo(timetableAlong(track, l, T0 + 299), 0);
    expect(rideStopPosition(track, out[299]!).pos).toBeCloseTo(2.49, 1);
  });

  it('takes the return pass after a U-turn on the same street', () => {
    const shape: [number, number][] = [
      [32, LON],
      [32.009, LON],
      [32, LON],
      [32, LON + 0.01],
    ];
    const stops: [number, number][] = [
      [32, LON],
      [32.009, LON],
      [32, LON + 0.01],
    ];
    const ul = leg(3, shape, stops);
    const ut = buildRideTrack(ul)!;
    const turn = 0.009 * 111_320;
    let state: RideTrackerState | null = null;
    // Up the street, round the turn, back down: distance along must keep growing.
    for (let s = 0; s <= 190; s++) {
      const m = s * 10;
      const north = m <= turn ? m : 2 * turn - m;
      state = stepRideTracker(state, ut, ul, fixAt(north, 1_000_000 + s * 1000, s % 2 ? 6 : -6), 1_000_000 + s * 1000, T0 + s);
      expect(Math.abs(state.alongM - m)).toBeLessThan(40);
    }
  });
});
