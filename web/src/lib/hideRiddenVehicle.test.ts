import { describe, expect, it } from 'vitest';
import type { VehiclePosition } from '../types';
import { hideRiddenVehicle } from './hideRiddenVehicle';

const bus = (id: string, line: string, lat: number): VehiclePosition => ({
  vehicleId: id,
  routeId: line,
  lineName: line,
  lat,
  lon: 34.8,
  timestamp: 0,
});
const rider = { lat: 32.05, lon: 34.8 };
const is506 = (v: VehiclePosition) => v.lineName === '506';

describe('hideRiddenVehicle', () => {
  it('drops the nearest bus of the ridden line, even when it lags behind', () => {
    const vs = [bus('a', '506', 32.04), bus('b', '506', 31.95), bus('c', '500', 32.05)];
    expect(hideRiddenVehicle(vs, rider, is506).map((v) => v.vehicleId)).toEqual(['b', 'c']);
  });

  it('keeps everything when no bus of the line is close', () => {
    const vs = [bus('b', '506', 31.95)];
    expect(hideRiddenVehicle(vs, rider, is506)).toHaveLength(1);
  });

  it('keeps everything without a GPS position', () => {
    const vs = [bus('a', '506', 32.05)];
    expect(hideRiddenVehicle(vs, null, is506)).toHaveLength(1);
  });
});
