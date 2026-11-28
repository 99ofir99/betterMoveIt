/**
 * Last Stations board ("nearby stops + next departures"), kept in memory and
 * localStorage so opening the Stations tab shows the list at once instead of
 * the "Finding nearby stops…" loader. A fresh board replaces it when it lands.
 */

import type { LatLon, NearbyStopBoard } from '../types';
import { haversine } from './tripGuidance';

const KEY = 'bmi.nearbyBoard.v1';

/** Reuse only when the user is about where it was saved. */
export const NEARBY_CACHE_ORIGIN_M = 200;
/** Older boards are not shown (their departures are too stale to count down). */
export const NEARBY_CACHE_MAX_AGE_MS = 30 * 60 * 1000;

export type NearbyBoardSnapshot = {
  origin: LatLon;
  stops: NearbyStopBoard[];
  savedAt: number;
};

let memory: NearbyBoardSnapshot | null = null;

export function saveNearbyBoard(snap: NearbyBoardSnapshot): void {
  memory = snap;
  try {
    localStorage.setItem(KEY, JSON.stringify(snap));
  } catch {
    /* private mode / quota: the memory copy still helps this session */
  }
}

export function readNearbyBoard(): NearbyBoardSnapshot | null {
  if (memory) return memory;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const snap = JSON.parse(raw) as NearbyBoardSnapshot;
    if (!snap?.origin || !Array.isArray(snap.stops) || !Number.isFinite(snap.savedAt)) return null;
    memory = snap;
    return snap;
  } catch {
    return null;
  }
}

/** Departures counted down by the time since saving; buses that left are dropped. */
export function ageBoard(stops: NearbyStopBoard[], elapsedMs: number): NearbyStopBoard[] {
  const passed = Math.max(0, elapsedMs) / 60_000;
  return stops.map((s) => {
    if (!s.departures) return s;
    const departures = s.departures
      .map((d) => {
        const next = d.next
          .map((n) => ({ ...n, minutes: Math.round(n.minutes - passed) }))
          .filter((n) => n.minutes >= 0);
        return { ...d, next, minutes: next[0]?.minutes ?? null };
      })
      .filter((d) => d.next.length > 0)
      .sort((a, b) => (a.minutes ?? 0) - (b.minutes ?? 0));
    return { ...s, departures };
  });
}

/** The saved board if it was made near `origin` recently, with minutes aged. */
export function usableNearbyBoard(
  snap: NearbyBoardSnapshot | null,
  origin: LatLon,
  nowMs = Date.now(),
): NearbyStopBoard[] | null {
  if (!snap || snap.stops.length === 0) return null;
  const age = nowMs - snap.savedAt;
  if (age < 0 || age > NEARBY_CACHE_MAX_AGE_MS) return null;
  if (haversine(origin, snap.origin) > NEARBY_CACHE_ORIGIN_M) return null;
  return ageBoard(snap.stops, age);
}

/** Only for tests. */
export function _resetNearbyBoardMemory(): void {
  memory = null;
}
