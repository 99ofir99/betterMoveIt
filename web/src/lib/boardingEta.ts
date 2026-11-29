/**
 * Shared boarding ETA helpers — prefer live board minutes (SIRI / vehicle),
 * fall back to scheduled clock. Moovit-style: green live countdown, not "Now" for 1–2 min.
 */

import type {
  ArrivalConfidence,
  ArrivalSource,
  DepartureGroup,
  RouteInfo,
  TransitLeg,
} from '../types';
import { minutesUntilDepart, secondsSinceLocalMidnight } from './format';
import { dayOffsetOf, departureHasPassed } from './journeyStale';

export interface LeaveEtaEntry {
  minutes: number;
  departure: number;
  live: boolean;
  confidence?: ArrivalConfidence;
  source?: ArrivalSource;
  nextDay?: boolean;
  /** The planned bus has already left (shown as "Departed", never "now"). */
  departed?: boolean;
  /** Live delay of the ride, seconds (already included in `departure` / `minutes`). */
  delaySec?: number;
}

/** Boarding ETA of a ride whose live delay (if any) is already applied to its times. */
export function legBoardingEta(leg: TransitLeg, nowSec = secondsSinceLocalMidnight()): LeaveEtaEntry {
  const day = dayOffsetOf(leg);
  const live = leg.live;
  const tracked = live != null && live.confidence !== 'none';
  // Live: gone once the bus has left the stop. Timetable: once its time has passed.
  const departed = live ? live.passed : departureHasPassed(leg.departure, nowSec, day);
  if (departed) {
    return {
      minutes: 0,
      departure: leg.departure,
      live: false,
      confidence: 'none',
      source: 'schedule',
      departed: true,
      delaySec: live?.delaySec,
    };
  }
  const { minutes, nextDay } = minutesUntilDepart(leg.departure, nowSec, day ?? (live ? 0 : null));
  return {
    minutes,
    departure: leg.departure,
    live: tracked,
    confidence: live?.confidence ?? 'none',
    source: live?.source ?? 'schedule',
    nextDay,
    delaySec: live?.delaySec,
  };
}

/** Match a departure group to planned / alternative routes. */
export function groupMatchesRoutes(group: DepartureGroup, routes: RouteInfo[]): boolean {
  const names = new Set(routes.flatMap((r) => [r.shortName, r.displayName].filter(Boolean)));
  const indices = new Set(routes.map((r) => r.index).filter((i) => i != null));
  return (
    names.has(group.route.shortName) ||
    names.has(group.route.displayName ?? '') ||
    (group.route.index != null && indices.has(group.route.index))
  );
}

/** Collect soonest leave ETAs for matching lines from a stop board. */
export function leaveEtasFromBoard(
  groups: DepartureGroup[],
  routes: RouteInfo[],
  limit = 3,
  /**
   * Skip buses leaving before this many minutes from now. A journey card planned on
   * a later trip (e.g. 24 at 18:06) must not say "Leaves 2 min" for the bus before it.
   */
  minMinutes = 0,
  /**
   * The planned bus (planner trip index). It always counts, even when live GPS says it
   * comes earlier than planned, and nothing before it is shown.
   */
  plannedTrip?: number
): LeaveEtaEntry[] {
  const matched = groups.filter((g) => groupMatchesRoutes(g, routes));
  const plannedAt =
    plannedTrip == null
      ? undefined
      : matched.flatMap((g) => g.next).find((n) => n.tripId === plannedTrip)?.minutes;
  const floor = plannedAt != null ? Math.min(minMinutes, plannedAt) : minMinutes;
  const entries: LeaveEtaEntry[] = [];
  for (const g of matched) {
    for (const n of g.next) {
      if (n.minutes < floor) continue;
      // Live (colored) only when GPS-backed confidence is present (Moovit).
      entries.push({
        minutes: n.minutes,
        departure: n.departure,
        live: Boolean(n.live),
        confidence: n.confidence,
        source: n.source,
      });
    }
  }
  entries.sort((a, b) => a.minutes - b.minutes || a.departure - b.departure);
  return entries.slice(0, limit);
}

/**
 * Buses of the planned line(s) that come after the planned trip at its boarding stop
 * ("Leaves 4 min, 16 min, 31 min": the planned bus, then these).
 */
export function busesAfterPlanned(
  groups: DepartureGroup[],
  routes: RouteInfo[],
  plannedTrip: number | undefined,
  limit = 2
): LeaveEtaEntry[] {
  const entries: LeaveEtaEntry[] = [];
  for (const g of groups) {
    if (!groupMatchesRoutes(g, routes)) continue;
    for (const n of g.next) {
      if (plannedTrip != null && n.tripId === plannedTrip) continue;
      entries.push({
        minutes: n.minutes,
        departure: n.departure,
        live: Boolean(n.live),
        confidence: n.confidence,
        source: n.source,
      });
    }
  }
  entries.sort((a, b) => a.minutes - b.minutes || a.departure - b.departure);
  return entries.slice(0, limit + 3);
}

/**
 * Boarding ETA for a transit leg from the stop board, or null (use the schedule).
 * When the planner said which trip it is, only that exact bus counts: another bus
 * of the same line (e.g. the next one, an hour later) would contradict the rest of
 * the itinerary (its alighting time, the transfer after it).
 */
export function bestBoardingMinutes(
  groups: DepartureGroup[],
  leg: TransitLeg,
  altRoutes?: RouteInfo[],
  minMinutes = 0
): LeaveEtaEntry | null {
  const routes = altRoutes?.length ? altRoutes : [leg.route];
  if (leg.tripIndex != null) return plannedTripEta(groups, routes, leg.tripIndex);
  const etas = leaveEtasFromBoard(groups, routes, 1, minMinutes);
  return etas[0] ?? null;
}

/** The board entry for one exact trip, or null when the board does not list it. */
export function plannedTripEta(
  groups: DepartureGroup[],
  routes: RouteInfo[],
  tripIndex: number
): LeaveEtaEntry | null {
  for (const g of groups) {
    if (!groupMatchesRoutes(g, routes)) continue;
    const n = g.next.find((x) => x.tripId === tripIndex);
    if (n) {
      return {
        minutes: n.minutes,
        departure: n.departure,
        live: Boolean(n.live),
        confidence: n.confidence,
        source: n.source,
      };
    }
  }
  return null;
}

/** Minutes before a planned boarding that a live bus may still count as "this" trip. */
export const PLANNED_TRIP_SLACK_MIN = 2;
