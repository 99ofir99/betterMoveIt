/**
 * Live state of planned rides, shared by every screen.
 *
 * A planned ride names its timetable trip. The server knows, per trip, how late or early
 * the bus is right now (`/api/trips/live`). Every screen that shows a time of that ride
 * (results card, route details, map stop dots, waiting, live navigation) reads the delay
 * from this one store, so they all say the same thing.
 *
 * Screens register the rides they show with {@link watchTripLive}; one poller asks the
 * server for all of them together.
 */

import { useEffect, useSyncExternalStore } from 'react';
import type { TransitLeg, TripLive } from '../types';
import { api } from './api';
import { israelClock } from './format';

const POLL_MS = 15_000;
/** Without a fresh answer for this long the delay is dropped (back to the timetable). */
const STALE_MS = 75_000;
/** Rides further than this from now have no live data worth asking for. */
const WATCH_AHEAD_SEC = 3 * 3600;
const WATCH_BEHIND_SEC = 5 * 3600;
/** A seeded answer nobody watches yet (results still rendering) is kept this long. */
const UNWATCHED_KEEP_MS = 30_000;

const watched = new Map<string, number>();
const data = new Map<string, { live: TripLive; at: number }>();
const listeners = new Set<() => void>();
let version = 0;
let timer: number | null = null;
let inflight: AbortController | null = null;
let kick: number | null = null;

function emit() {
  version += 1;
  listeners.forEach((fn) => fn());
}

/** Israel's UTC offset in seconds, from the wall clock (rounded: clocks differ by ms). */
function israelOffsetSec(now = new Date()): number {
  const c = israelClock(now);
  const [y, m, d] = c.isoDate.split('-').map(Number);
  const wall = Date.UTC(y, m - 1, d) / 1000 + c.seconds;
  return Math.round((wall - now.getTime() / 1000) / 900) * 900;
}

/** Epoch seconds of a timetable clock time on an Israel service date. */
export function serviceEpochSec(isoDate: string, seconds: number, now = new Date()): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 1000 + seconds - israelOffsetSec(now);
}

/**
 * Store key of a planned ride: trip index + the timetable time it leaves the boarding
 * stop. Null when the ride cannot have live data (no trip, or too far from now).
 */
export function tripLiveKey(leg: TransitLeg, now = new Date()): string | null {
  if (leg.tripIndex == null) return null;
  const date = leg.serviceDate ?? israelClock(now).isoDate;
  const dep = leg.scheduledDeparture ?? leg.departure;
  const at = serviceEpochSec(date, dep, now) + (!leg.serviceDate && leg.nextDay ? 86400 : 0);
  const ahead = at - now.getTime() / 1000;
  if (ahead > WATCH_AHEAD_SEC || ahead < -WATCH_BEHIND_SEC) return null;
  return `${leg.tripIndex}@${at}`;
}

async function poll() {
  if (watched.size === 0) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  inflight?.abort();
  const ctrl = new AbortController();
  inflight = ctrl;
  const keys = [...watched.keys()].slice(0, 60);
  try {
    const trips = await api.tripsLive(keys, ctrl.signal);
    if (ctrl.signal.aborted) return;
    const at = Date.now();
    for (const t of trips) data.set(`${t.trip}@${t.at}`, { live: t, at });
    for (const [k, v] of [...data]) if (!watched.has(k) && at - v.at > UNWATCHED_KEEP_MS) data.delete(k);
    emit();
  } catch {
    /* keep the last answer until it goes stale */
  }
}

function schedule() {
  if (watched.size === 0) {
    if (timer != null) window.clearInterval(timer);
    timer = null;
    return;
  }
  if (timer == null) {
    timer = window.setInterval(() => void poll(), POLL_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void poll();
    });
  }
}

/** Ask for these rides' live state until the returned function is called. */
export function watchTripLive(keys: Array<string | null>): () => void {
  const mine = keys.filter((k): k is string => Boolean(k));
  let fresh = false;
  for (const k of mine) {
    const n = watched.get(k) ?? 0;
    if (n === 0) fresh = true;
    watched.set(k, n + 1);
  }
  schedule();
  if (fresh && kick == null) {
    // One request for everything a screen registers in the same render.
    kick = window.setTimeout(() => {
      kick = null;
      void poll();
    }, 30);
  }
  return () => {
    for (const k of mine) {
      const n = (watched.get(k) ?? 1) - 1;
      if (n <= 0) watched.delete(k);
      else watched.set(k, n);
    }
    schedule();
  };
}

/**
 * Put answers that came with a route search into the store, so the results show live
 * times on their first paint instead of the timetable followed by a jump.
 */
export function seedTripLive(list: TripLive[] | undefined): void {
  if (!list?.length) return;
  const at = Date.now();
  for (const t of list) data.set(`${t.trip}@${t.at}`, { live: t, at });
  emit();
}

/** Last known live state of a ride, or undefined (unknown / stale: use the timetable). */
export function getTripLive(key: string | null): TripLive | undefined {
  if (!key) return undefined;
  const hit = data.get(key);
  if (!hit || Date.now() - hit.at > STALE_MS) return undefined;
  return hit.live;
}

export function subscribeTripLive(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Re-render when live data arrives; returns a version to use as a memo dependency. */
export function useTripLiveVersion(): number {
  return useSyncExternalStore(subscribeTripLive, () => version, () => version);
}

/** Keep these rides polled while the component is mounted. */
export function useWatchTripLive(keys: Array<string | null>): void {
  const joined = keys.filter(Boolean).join(',');
  useEffect(() => {
    if (!joined) return;
    return watchTripLive(joined.split(','));
  }, [joined]);
}

/** Test hook: put an answer in the store as if the server had sent it. */
export function __setTripLiveForTest(live: TripLive | null, key?: string): void {
  if (live) data.set(`${live.trip}@${live.at}`, { live, at: Date.now() });
  else if (key) data.delete(key);
  else data.clear();
  emit();
}
