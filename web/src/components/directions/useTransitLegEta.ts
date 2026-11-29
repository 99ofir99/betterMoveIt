/**
 * Logic — live/scheduled boarding ETA for one transit leg in the trip preview.
 * Visuals live in TransitLegEtaBadge.tsx.
 *
 * A planned ride names its timetable trip, so its time is that trip's timetable time
 * plus the bus's live delay (lib/liveJourney.ts): the same number every other screen
 * shows for this ride. A late bus keeps counting down after its timetable time, and a
 * bus that ran early says "Departed" as soon as it has gone.
 *
 * Rides without a trip (old saved journeys) fall back to the stop board for
 * "Depart now" only: the board is always "from now" and would otherwise surface the
 * day's first matching bus (e.g. 5:03) instead of the planned connection.
 */

import { useMemo } from 'react';
import { bestBoardingMinutes, legBoardingEta, type LeaveEtaEntry } from '../../lib/boardingEta';
import type { RouteInfo, TransitLeg } from '../../types';
import { useStopDepartures } from '../trip/useStopDepartures';
import { useClockTick } from '../../lib/useClockTick';
import { dayOffsetOf, plannedRideMinMinutes } from '../../lib/journeyStale';
import { useLiveLeg } from '../../lib/liveJourney';

export function useTransitLegEta(
  leg: TransitLeg,
  alternatives?: RouteInfo[],
  departNow = false
): LeaveEtaEntry {
  const liveLeg = useLiveLeg(leg);
  // Only rides without a trip id still need the stop board.
  const stopId = departNow && leg.tripIndex == null ? leg.from.stopId : null;
  const board = useStopDepartures(stopId);
  // The countdown is "from now": without a tick it froze at the minutes left when the
  // screen opened (a train at 10:01 still said "1 min" at 10:01).
  const tick = useClockTick();
  const routesKey = (alternatives ?? [leg.route])
    .map((r) => `${r.index ?? ''}:${r.shortName}`)
    .join('|');

  return useMemo(() => {
    const eta = legBoardingEta(liveLeg);
    if (eta.departed || liveLeg.tripIndex != null || !departNow) return eta;
    const routes = alternatives && alternatives.length > 0 ? alternatives : [leg.route];
    // Only buses from the planned one on; an earlier bus belongs to another itinerary.
    const fromBoard = bestBoardingMinutes(
      board,
      leg,
      routes,
      plannedRideMinMinutes(leg.departure, undefined, dayOffsetOf(leg))
    );
    return fromBoard ?? eta;
    // routesKey captures alternatives + primary route identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick, board, departNow, liveLeg, routesKey]);
}
