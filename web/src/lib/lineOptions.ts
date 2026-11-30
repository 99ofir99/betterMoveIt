/**
 * Moovit "Switch" in the route details: a results card bundles equivalent lines
 * (500 / 506), but the details show one line at a time. For each bundled ride
 * this lists every line separately, with its own departures and the real
 * itinerary (a member journey of the card) that rides it, so picking a line
 * swaps the whole trip: times, map and live buses follow the choice.
 */

import type { Journey, RouteInfo, TransitLeg } from '../types';
import { sameCorridorRoute, transitLegAt } from './corridorLine';

export interface LineOption {
  route: RouteInfo;
  /** The itinerary that rides this line at the slot (undefined: no trip found). */
  journey?: Journey;
  /** That itinerary's ride at the slot. */
  leg?: TransitLeg;
  /** Upcoming boarding times of this line among the card's options (sec, sorted). */
  departures: number[];
  /** The line the shown itinerary rides now. */
  selected: boolean;
}

function routesBefore(journey: Journey, slot: number): RouteInfo[] {
  const out: RouteInfo[] = [];
  for (let i = 0; i < slot; i++) {
    const leg = transitLegAt(journey, i);
    if (leg) out.push(leg.route);
  }
  return out;
}

function sameEarlierRides(a: Journey, b: Journey, slot: number): boolean {
  const ra = routesBefore(a, slot);
  const rb = routesBefore(b, slot);
  return ra.length === rb.length && ra.every((r, i) => sameCorridorRoute(r, rb[i]!));
}

/**
 * One option per bundled line at transit slot `slot`. Empty when the slot has
 * no alternatives (a single line needs no switch).
 */
export function lineOptionsForSlot(
  active: Journey,
  members: readonly Journey[],
  alternatives: readonly RouteInfo[] | undefined,
  slot: number,
): LineOption[] {
  if (!alternatives || alternatives.length < 2) return [];
  const activeLeg = transitLegAt(active, slot);
  if (!activeLeg) return [];
  const pool = members.includes(active) ? members : [active, ...members];

  return alternatives.map((route) => {
    const riders = pool.filter((j) => {
      const leg = transitLegAt(j, slot);
      return leg != null && sameCorridorRoute(leg.route, route);
    });
    const selected = sameCorridorRoute(activeLeg.route, route);
    let journey: Journey | undefined;
    if (selected) {
      journey = active;
    } else {
      // Same earlier rides first (switching the 2nd bus keeps the 1st), then
      // the soonest arrival, then the soonest departure.
      const ranked = [...riders].sort((a, b) => {
        const ka = sameEarlierRides(a, active, slot) ? 0 : 1;
        const kb = sameEarlierRides(b, active, slot) ? 0 : 1;
        if (ka !== kb) return ka - kb;
        if (a.arrivalSeconds !== b.arrivalSeconds) return a.arrivalSeconds - b.arrivalSeconds;
        return a.departSeconds - b.departSeconds;
      });
      journey = ranked[0];
    }
    const leg = journey ? transitLegAt(journey, slot) : undefined;
    const departures = [
      ...new Set(
        riders
          .map((j) => transitLegAt(j, slot)?.departure)
          .filter((d): d is number => d != null && Number.isFinite(d)),
      ),
    ].sort((a, b) => a - b);
    return { route, journey, leg, departures, selected };
  });
}

/** The line after `current` among the options that have a trip (wraps around). */
export function nextLineOption(options: readonly LineOption[]): LineOption | undefined {
  const usable = options.filter((o) => o.journey);
  if (usable.length < 2) return undefined;
  const at = usable.findIndex((o) => o.selected);
  return usable[(at + 1) % usable.length];
}

/**
 * Card alternatives with the slots the rider picked narrowed to the picked
 * line, so live buses and the started trip follow the choice.
 */
export function narrowAlternatives(
  alternatives: RouteInfo[][] | undefined,
  journey: Journey,
  pickedSlots: readonly number[],
): RouteInfo[][] | undefined {
  if (!alternatives || pickedSlots.length === 0) return alternatives;
  return alternatives.map((alts, slot) => {
    if (!pickedSlots.includes(slot)) return alts;
    const leg = transitLegAt(journey, slot);
    return leg ? [leg.route] : alts;
  });
}
