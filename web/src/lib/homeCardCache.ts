/**
 * Last trip the home card planned, kept in localStorage so reopening the app
 * shows it at once instead of a skeleton while the server plans again (seconds
 * on Render's free tier, up to a minute when it was asleep). The fresh plan
 * replaces it as soon as it lands.
 */

import type { Journey, LatLon, Place } from '../types';
import { haversine } from './tripGuidance';
import { journeyHasDeparted } from './journeyStale';

/** One entry per destination (home and work each keep theirs), newest first. */
const KEY = 'bmi.homeCardTrips.v2';
const OLD_KEY = 'bmi.homeCardTrip.v1';
const MAX_ENTRIES = 6;

/** Reuse only when planned from about the same spot (GPS fix drifts indoors). */
export const HOME_CACHE_ORIGIN_M = 300;
/** Older plans may miss a faster bus that was added since; plan fresh then. */
export const HOME_CACHE_MAX_AGE_MS = 2 * 60 * 60 * 1000;
/**
 * Past that, the remembered trip still shows its route (lines, walks, about how long)
 * while fresh times load, marked as not current. The same route from the same
 * spot rarely changes within a couple of weeks.
 */
export const HOME_ROUTE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

export type HomeCardTrip = {
  place: Place;
  origin: LatLon;
  journey: Journey;
  savedAt: number;
};

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function readAll(): HomeCardTrip[] {
  const st = storage();
  if (!st) return [];
  try {
    const raw = st.getItem(KEY);
    if (raw) {
      const list = JSON.parse(raw) as unknown;
      return Array.isArray(list) ? (list as HomeCardTrip[]) : [];
    }
    const old = st.getItem(OLD_KEY);
    return old ? [JSON.parse(old) as HomeCardTrip] : [];
  } catch {
    return [];
  }
}

function samePlace(a: Place | undefined, b: Place): boolean {
  return Boolean(a) && a!.lat === b.lat && a!.lon === b.lon;
}

export function saveHomeCardTrip(trip: HomeCardTrip): void {
  try {
    const rest = readAll().filter((t) => !samePlace(t?.place, trip.place));
    storage()?.setItem(KEY, JSON.stringify([trip, ...rest].slice(0, MAX_ENTRIES)));
  } catch {
    /* quota / private mode: the card just plans as before */
  }
}

/** Pure check, separate from storage so it can be tested. */
export function usableHomeCardTrip(
  trip: HomeCardTrip | null,
  place: Place,
  origin: LatLon,
  nowMs = Date.now(),
  nowSec?: number,
): Journey | null {
  if (!trip?.journey || !trip.place || !trip.origin) return null;
  if (trip.place.lat !== place.lat || trip.place.lon !== place.lon) return null;
  if (nowMs - trip.savedAt > HOME_CACHE_MAX_AGE_MS || nowMs < trip.savedAt) return null;
  if (haversine(trip.origin, origin) > HOME_CACHE_ORIGIN_M) return null;
  if (journeyHasDeparted(trip.journey, nowSec)) return null;
  return trip.journey;
}

/**
 * The route of an older trip from about here to `place` (its times are not current):
 * shown while the fresh plan loads instead of an empty card.
 */
export function usualHomeCardRoute(
  trip: HomeCardTrip | null,
  place: Place,
  origin: LatLon,
  nowMs = Date.now(),
): Journey | null {
  if (!trip?.journey?.legs || !trip.place || !trip.origin) return null;
  if (trip.place.lat !== place.lat || trip.place.lon !== place.lon) return null;
  if (nowMs - trip.savedAt > HOME_ROUTE_MAX_AGE_MS) return null;
  if (haversine(trip.origin, origin) > HOME_CACHE_ORIGIN_M) return null;
  return trip.journey;
}

/**
 * `fresh`: the remembered trip is still ahead (show it as is).
 * Not fresh: only its route is worth showing until the new plan lands.
 */
export function loadHomeCardTrip(
  place: Place,
  origin: LatLon,
): { journey: Journey; fresh: boolean } | null {
  try {
    const trip = readAll().find((t) => samePlace(t?.place, place)) ?? null;
    const fresh = usableHomeCardTrip(trip, place, origin);
    if (fresh) return { journey: fresh, fresh: true };
    const usual = usualHomeCardRoute(trip, place, origin);
    return usual ? { journey: usual, fresh: false } : null;
  } catch {
    return null;
  }
}
