/**
 * When the planned bus reaches each stop of a ride (map stop dots).
 *
 * The boarding stop's board says how many minutes until that bus leaves and how
 * sure we are (live GPS tier or schedule). Later stops keep the timetable's
 * spacing from the boarding stop, so a bus 3 min late at the boarding stop is
 * taken as 3 min late further along too.
 */

import type { ArrivalConfidence, ArrivalSource, TransitLeg } from '../types';
import type { LeaveEtaEntry } from './boardingEta';
import { minutesUntilDepart, secondsSinceLocalMidnight } from './format';
import { dayOffsetOf, departureHasPassed } from './journeyStale';

export interface RideStop {
  id: string;
  name: string;
  /** Public stop code (the number on the sign), when the planner sent it. */
  code?: string;
  lat: number;
  lon: number;
  /** Scheduled arrival, seconds since the service day's midnight. */
  arrival: number;
  kind: 'board' | 'middle' | 'alight';
}

export interface StopArrivalEta {
  /** Minutes from now (0 = now). */
  minutes: number;
  /** Expected clock time, seconds since midnight (may exceed 86400). */
  clockSec: number;
  confidence: ArrivalConfidence;
  source: ArrivalSource;
  /** The bus has already passed this stop. */
  passed: boolean;
  nextDay?: boolean;
}

/** Boarding stop, every stop in between, then the alighting stop — those with coordinates. */
export function rideStops(leg: TransitLeg): RideStop[] {
  const out: RideStop[] = [];
  const codeOf = (id?: string) => (id ? leg.intermediateStops?.find((s) => s.id === id)?.code : undefined);
  const board = leg.from;
  if (Number.isFinite(board.lat) && Number.isFinite(board.lon)) {
    out.push({
      id: board.stopId ?? `board-${leg.departure}`,
      name: leg.fromName,
      code: codeOf(board.stopId),
      lat: board.lat,
      lon: board.lon,
      arrival: leg.departure,
      kind: 'board',
    });
  }
  for (const s of leg.intermediateStops ?? []) {
    if (s.lat == null || s.lon == null || !Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
    out.push({ id: s.id, name: s.name, code: s.code, lat: s.lat, lon: s.lon, arrival: s.arrival, kind: 'middle' });
  }
  const alight = leg.to;
  if (Number.isFinite(alight.lat) && Number.isFinite(alight.lon)) {
    out.push({
      id: alight.stopId ?? `alight-${leg.arrival}`,
      name: leg.toName,
      code: codeOf(alight.stopId),
      lat: alight.lat,
      lon: alight.lon,
      arrival: leg.arrival,
      kind: 'alight',
    });
  }
  return out;
}

/**
 * Expected arrival at a stop of `leg`, given the boarding ETA (live or schedule)
 * from useTransitLegEta.
 */
export function stopArrivalEta(
  leg: TransitLeg,
  stopArrivalSec: number,
  boarding: LeaveEtaEntry,
  nowSec = secondsSinceLocalMidnight(),
): StopArrivalEta {
  const day = dayOffsetOf(leg);
  const tracked = leg.live != null && leg.live.confidence !== 'none';
  // Already on the way (or gone): the stop's own time decides (live when the bus is
  // tracked: `leg` then carries its delay; else the timetable).
  if (boarding.departed) {
    const passed = departureHasPassed(stopArrivalSec, nowSec, day);
    const { minutes, nextDay } = minutesUntilDepart(stopArrivalSec, nowSec, day ?? (leg.live ? 0 : null));
    return {
      minutes: passed ? 0 : minutes,
      clockSec: stopArrivalSec,
      confidence: tracked ? leg.live!.confidence : 'none',
      source: tracked ? 'live' : 'schedule',
      passed,
      nextDay,
    };
  }
  const offsetMin = Math.max(0, (stopArrivalSec - leg.departure) / 60);
  const minutes = Math.max(0, Math.round(boarding.minutes + offsetMin));
  const live = boarding.confidence != null && boarding.confidence !== 'none';
  return {
    minutes,
    // The stop's own clock when the ride's times already include the delay (or there
    // is none); a board-only live ETA shows the delay as now + minutes.
    clockSec: live && !leg.live ? nowSec + minutes * 60 : stopArrivalSec,
    confidence: boarding.confidence ?? (boarding.live ? 'high' : 'none'),
    source: boarding.source ?? (boarding.live ? 'live' : 'schedule'),
    passed: false,
    nextDay: boarding.nextDay,
  };
}
