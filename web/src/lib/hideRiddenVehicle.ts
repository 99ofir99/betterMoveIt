/**
 * While riding, the rider *is* the bus: its live marker lags 1–3 minutes and
 * shows up behind them on the route. Drop the one vehicle of the ridden line
 * nearest the rider (other buses of that line stay visible).
 */

import type { LatLon, VehiclePosition } from '../types';
import { haversine } from './tripGuidance';

/** Lag of a couple of minutes at city speeds; farther away it's another bus. */
export const RIDDEN_VEHICLE_MAX_M = 2_000;

export function hideRiddenVehicle<V extends VehiclePosition>(
  vehicles: V[],
  rider: LatLon | null,
  isRiddenLine: (v: V) => boolean,
): V[] {
  if (!rider) return vehicles;
  let best = -1;
  let bestDist = RIDDEN_VEHICLE_MAX_M;
  vehicles.forEach((v, i) => {
    if (!isRiddenLine(v)) return;
    const d = haversine(rider, { lat: v.lat, lon: v.lon });
    if (d <= bestDist) {
      bestDist = d;
      best = i;
    }
  });
  return best < 0 ? vehicles : vehicles.filter((_, i) => i !== best);
}
