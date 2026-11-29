/**
 * Apply live delays to a planned journey.
 *
 * The planner works from the timetable. When the bus of a ride is tracked, the whole ride
 * moves by its delay: boarding, every stop on the way and getting off. The journey's own
 * "leave at" and "arrive" times follow its first and last ride. Everything downstream
 * (cards, itinerary, countdowns, live navigation) keeps reading the same fields, so one
 * transformation makes every screen agree.
 *
 * Pure: `get` supplies the live state of a ride (default: the shared store).
 */

import { useMemo } from 'react';
import type { Journey, Leg, LegLive, TransitLeg, TripLive } from '../types';
import { getTripLive, tripLiveKey, useTripLiveVersion, useWatchTripLive } from './tripLive';

export type LiveLookup = (leg: TransitLeg) => TripLive | undefined;

const storeLookup: LiveLookup = (leg) => getTripLive(tripLiveKey(leg));

/** The leg with timetable times (undoes a previous {@link withLegLive}). */
export function scheduledLeg(leg: TransitLeg): TransitLeg {
  if (!leg.live || leg.scheduledDeparture == null) return leg;
  const shift = leg.departure - leg.scheduledDeparture;
  const { live: _live, scheduledDeparture, scheduledArrival, connectionAtRisk: _risk, ...rest } = leg;
  return {
    ...rest,
    departure: scheduledDeparture,
    arrival: scheduledArrival ?? leg.arrival - shift,
    intermediateStops: leg.intermediateStops?.map((s) => ({
      ...s,
      arrival: s.arrival - shift,
      departure: s.departure - shift,
    })),
  };
}

function legLiveOf(live: TripLive | undefined): LegLive | null {
  if (!live || live.finished || live.delaySec == null || !Number.isFinite(live.delaySec)) return null;
  return {
    delaySec: live.delaySec,
    confidence: live.confidence ?? 'none',
    source: live.source ?? (live.live ? 'live' : 'schedule'),
    passed: Boolean(live.passed),
    lastUpdated: live.lastUpdated,
    vehicleId: live.vehicleId,
  };
}

/** One ride moved by its live delay (or unchanged when nothing is known). */
export function withLegLive(leg: TransitLeg, live: TripLive | undefined): TransitLeg {
  const base = scheduledLeg(leg);
  const info = legLiveOf(live);
  if (!info) return base;
  const d = info.delaySec;
  return {
    ...base,
    departure: base.departure + d,
    arrival: base.arrival + d,
    intermediateStops: base.intermediateStops?.map((s) => ({
      ...s,
      arrival: s.arrival + d,
      departure: s.departure + d,
    })),
    live: info,
    scheduledDeparture: base.departure,
    scheduledArrival: base.arrival,
  };
}

function signature(legs: Leg[], get: LiveLookup): string {
  let sig = '';
  for (const leg of legs) {
    if (leg.mode !== 'transit') continue;
    const info = legLiveOf(get(leg));
    sig += info ? `${info.delaySec}:${info.confidence}:${info.passed ? 1 : 0};` : '-;';
  }
  return sig;
}

const memo = new WeakMap<Journey, { sig: string; out: Journey }>();

/**
 * The journey as it is expected to run now. Returns the same object while the live
 * state is unchanged (and the input itself when no ride has live data).
 */
export function liveJourney(journey: Journey, get: LiveLookup = storeLookup): Journey {
  const sig = signature(journey.legs, get);
  const hit = memo.get(journey);
  if (hit && hit.sig === sig) return hit.out;

  let any = false;
  let firstDelay: number | null = null;
  let lastDelay = 0;
  let prevArrival: number | null = null;
  let prevLive = false;
  let walkSince = 0;
  const legs: Leg[] = journey.legs.map((leg) => {
    if (leg.mode !== 'transit') {
      walkSince += leg.durationSec || 0;
      return leg;
    }
    let out = withLegLive(leg, get(leg));
    const delay = out.live?.delaySec ?? 0;
    if (out.live) any = true;
    if (firstDelay == null) firstDelay = delay;
    lastDelay = delay;
    // The previous ride now arrives after this one leaves (only said when live data shows it).
    if (
      prevArrival != null &&
      (out.live || prevLive) &&
      !out.live?.passed &&
      prevArrival + walkSince > out.departure + 30
    ) {
      out = { ...out, connectionAtRisk: true };
    }
    prevArrival = out.arrival;
    prevLive = Boolean(out.live);
    walkSince = 0;
    return out;
  });

  const baseDepart = journey.scheduledDepartSeconds ?? journey.departSeconds;
  const baseArrive = journey.scheduledArrivalSeconds ?? journey.arrivalSeconds;
  const baseDuration = journey.scheduledDurationSec ?? journey.durationSec;
  let out: Journey;
  if (!any) {
    out =
      journey.scheduledDepartSeconds == null
        ? journey
        : {
            ...journey,
            legs,
            departSeconds: baseDepart,
            arrivalSeconds: baseArrive,
            durationSec: baseDuration,
            scheduledDepartSeconds: undefined,
            scheduledArrivalSeconds: undefined,
            scheduledDurationSec: undefined,
          };
  } else {
    const first = firstDelay ?? 0;
    out = {
      ...journey,
      legs,
      departSeconds: baseDepart + first,
      arrivalSeconds: baseArrive + lastDelay,
      durationSec: Math.max(60, baseDuration + lastDelay - first),
      scheduledDepartSeconds: baseDepart,
      scheduledArrivalSeconds: baseArrive,
      scheduledDurationSec: baseDuration,
    };
  }
  memo.set(journey, { sig, out });
  return out;
}

/** Store keys of a journey's rides (for {@link useWatchTripLive}). */
export function journeyLiveKeys(journey: Journey | null | undefined): Array<string | null> {
  if (!journey) return [];
  return journey.legs.filter((l): l is TransitLeg => l.mode === 'transit').map((l) => tripLiveKey(l));
}

/** The journey with live delays applied, kept up to date while mounted. */
export function useLiveJourney<T extends Journey | null | undefined>(journey: T): T {
  useWatchTripLive(journeyLiveKeys(journey));
  const version = useTripLiveVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (journey ? (liveJourney(journey) as T) : journey), [journey, version]);
}

/** One ride with its live delay applied, kept up to date while mounted. */
export function useLiveLeg(leg: TransitLeg): TransitLeg {
  useWatchTripLive([tripLiveKey(leg)]);
  const version = useTripLiveVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => withLegLive(leg, getTripLive(tripLiveKey(leg))), [leg, version]);
}
