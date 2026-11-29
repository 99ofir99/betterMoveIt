import { describe, expect, it } from 'vitest';
import { pickShapeForLeg, projectOntoLine, shapeBefore, snapVehiclesToTracks } from './snapVehicles';
import type { VehiclePosition } from '../types';

// East-bound line along lat 32.0 from lon 34.80 to 34.90.
const EAST: [number, number][] = [
  [32.0, 34.8],
  [32.0, 34.85],
  [32.0, 34.9],
];
const WEST: [number, number][] = [...EAST].reverse();

function bus(over: Partial<VehiclePosition>): VehiclePosition {
  return {
    vehicleId: 'v',
    routeId: '1',
    lineName: '500',
    operatorRef: '18',
    lat: 32.0,
    lon: 34.82,
    timestamp: Date.now(),
    ...over,
  };
}

describe('projectOntoLine', () => {
  it('drops a point perpendicular onto the segment', () => {
    const p = projectOntoLine({ lat: 32.001, lon: 34.83 }, EAST)!;
    expect(p.lat).toBeCloseTo(32.0, 6);
    expect(p.lon).toBeCloseTo(34.83, 6);
    expect(p.distM).toBeGreaterThan(100);
    expect(p.distM).toBeLessThan(120);
    expect(Math.round(p.bearing)).toBe(90);
  });
});

describe('snapVehiclesToTracks', () => {
  const track = { keys: ['18|500'], coords: EAST, exclusive: true };

  it('puts a nearby bus exactly on the line, arrow along the line', () => {
    const [v] = snapVehiclesToTracks([bus({ lat: 32.0012, bearing: 80 })], [track]);
    expect(v.lat).toBeCloseTo(32.0, 6);
    expect(v.lon).toBeCloseTo(34.82, 6);
    expect(Math.round(v.bearing!)).toBe(90);
  });

  it('hides a journey-line bus far from the shape (another variant)', () => {
    expect(snapVehiclesToTracks([bus({ lat: 31.95 })], [track])).toEqual([]);
  });

  it('hides a journey-line bus driving the other way', () => {
    expect(snapVehiclesToTracks([bus({ lat: 32.0005, bearing: 270 })], [track])).toEqual([]);
  });

  it('keeps an off-track bus when its line is a favourite', () => {
    const out = snapVehiclesToTracks([bus({ lat: 31.95 })], [track], ['18|500']);
    expect(out).toHaveLength(1);
    expect(out[0].lat).toBe(31.95);
  });

  it('leaves other lines untouched', () => {
    const other = bus({ lineName: '18', lat: 31.95 });
    expect(snapVehiclesToTracks([other], [track])).toEqual([other]);
  });

  it('non-exclusive track never hides', () => {
    const out = snapVehiclesToTracks([bus({ lat: 31.95 })], [{ ...track, exclusive: false }]);
    expect(out).toHaveLength(1);
  });
});

describe('pickShapeForLeg', () => {
  it('chooses the direction that passes boarding before alighting', () => {
    const from = { lat: 32.0, lon: 34.82 };
    const to = { lat: 32.0, lon: 34.88 };
    expect(pickShapeForLeg([WEST, EAST], from, to)).toBe(EAST);
    expect(pickShapeForLeg([WEST, EAST], to, from)).toBe(WEST);
    expect(pickShapeForLeg([EAST], { lat: 31.9, lon: 34.82 }, to)).toBeNull();
  });
});

describe('shapeBefore', () => {
  it('cuts the shape at the boarding stop', () => {
    const head = shapeBefore(EAST, { lat: 32.0, lon: 34.86 });
    expect(head[0]).toEqual([32.0, 34.8]);
    expect(head[head.length - 1][1]).toBeCloseTo(34.86, 6);
  });
});

describe('approachingOnly (Live location setting)', () => {
  // Rider boards at lon 34.85, the middle of the east-bound line.
  const track = { keys: ['18|500'], coords: EAST, exclusive: true, boardAt: { lat: 32.0, lon: 34.85 } };
  const before = bus({ vehicleId: 'before', lon: 34.82, bearing: 90 });
  const passed = bus({ vehicleId: 'passed', lon: 34.88, bearing: 90 });
  const atStop = bus({ vehicleId: 'at', lon: 34.8502, bearing: 90 });
  const otherLine = bus({ vehicleId: 'other', operatorRef: '5', lineName: '1', lon: 34.88 });

  it('shows every bus of the line by default', () => {
    const out = snapVehiclesToTracks([before, passed], [track]);
    expect(out.map((v) => v.vehicleId)).toEqual(['before', 'passed']);
  });

  it('keeps only buses that have not yet passed the boarding stop', () => {
    const out = snapVehiclesToTracks([before, passed, atStop, otherLine], [track], [], {
      approachingOnly: true,
    });
    expect(out.map((v) => v.vehicleId)).toEqual(['before', 'at', 'other']);
  });

  it('hides an off-line bus of the line even when it is a kept line', () => {
    const away = bus({ vehicleId: 'away', lat: 32.05, lon: 34.82 });
    const out = snapVehiclesToTracks([away], [track], ['18|500'], { approachingOnly: true });
    expect(out).toEqual([]);
  });

  it('does nothing for a track without a boarding stop', () => {
    const plain = { keys: ['18|500'], coords: EAST };
    const out = snapVehiclesToTracks([passed], [plain], [], { approachingOnly: true });
    expect(out).toHaveLength(1);
  });
});
