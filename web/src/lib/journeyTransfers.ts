/**
 * Transfer points of a journey: where you get off one ride and change to the next.
 *
 * Moovit marks each change on the route map with a label naming both lines, and the
 * itinerary calls out the stop where you get off. One entry per pair of consecutive
 * rides (walks in between are allowed).
 */

import type { Leg, TransitLeg } from '../types';

export interface JourneyTransfer {
  /** Index in `legs` of the ride you get off. */
  fromLegIndex: number;
  /** Index in `legs` of the ride you board next. */
  toLegIndex: number;
  fromLeg: TransitLeg;
  toLeg: TransitLeg;
  /** Where you get off (the alighting stop). */
  alight: { lat: number; lon: number; name: string };
  /** Where you board the next ride. */
  board: { lat: number; lon: number; name: string };
  /** Walking metres between the two rides (0 when you change at the same stop). */
  walkM: number;
  /** Alight and board are effectively the same place (same stop id, or under ~40 m apart). */
  sameSpot: boolean;
}

function metersBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const la = (a.lat * Math.PI) / 180;
  const lb = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(la) * Math.cos(lb) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function journeyTransfers(legs: Leg[]): JourneyTransfer[] {
  const out: JourneyTransfer[] = [];
  let prev: { leg: TransitLeg; index: number } | null = null;
  let walkM = 0;
  legs.forEach((leg, index) => {
    if (leg.mode === 'walk') {
      if (prev) walkM += leg.distanceM || 0;
      return;
    }
    if (prev) {
      const a = prev.leg.to;
      const b = leg.from;
      const sameStop = !!a.stopId && a.stopId === b.stopId;
      out.push({
        fromLegIndex: prev.index,
        toLegIndex: index,
        fromLeg: prev.leg,
        toLeg: leg,
        alight: { lat: a.lat, lon: a.lon, name: prev.leg.toName },
        board: { lat: b.lat, lon: b.lon, name: leg.fromName },
        walkM: Math.round(walkM),
        sameSpot: sameStop || metersBetween(a, b) < 40,
      });
    }
    prev = { leg, index };
    walkM = 0;
  });
  return out;
}

/** Index set of rides you get off to change to another ride. */
export function transferAlightLegs(legs: Leg[]): Map<number, JourneyTransfer> {
  return new Map(journeyTransfers(legs).map((x) => [x.fromLegIndex, x]));
}
