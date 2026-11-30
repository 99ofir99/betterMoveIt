/**
 * Hook managing the full lifecycle of an active trip navigation session.
 *
 * Logic:          resolveActiveLeg / buildNextAction (tripGuidance.ts)
 * GPS:            shared userLocation from useAppState (single watchPosition)
 * Screen on:      useWakeLock
 * Visuals:        TripProgressSheet / TripStartBar
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Journey, LatLon, RouteInfo } from '../types';
import type { TripPhase, NextAction, ActiveTripState, RideProgress } from '../components/trip/types';
import {
  buildRideTrack,
  rideStopPosition,
  stepRideTracker,
  type RideFix,
  type RideTrackerState,
} from './rideProgress';
import { latestGpsFix } from './useWatchLocation';
import { findCorridorMember, journeyHasCorridorRoute } from './corridorLine';
import { useWakeLock } from './useWakeLock';
import { resolveActiveLeg, computeLegProgress, buildNextAction, journeyRelativeNow } from './tripGuidance';
import {
  confirmsOnboard,
  findOnRouteLeg,
  onRouteFix,
  pushSample,
  type OnRouteSample,
} from './onboardDetect';
import {
  clearTripSession,
  loadTripSession,
  saveTripSession,
  type TripSessionSnapshot,
} from './tripSession';
import { t } from './i18n';
import { secondsSinceLocalMidnight } from './format';
import { journeyLiveKeys, liveJourney } from './liveJourney';
import { useTripLiveVersion, useWatchTripLive } from './tripLive';

const ALERTS_STORAGE_KEY = 'bmi_trip_alerts_enabled';

function loadAlertsEnabled(): boolean {
  try {
    const v = localStorage.getItem(ALERTS_STORAGE_KEY);
    return v === null ? true : v !== 'false';
  } catch {
    return true;
  }
}

function saveAlertsEnabled(value: boolean): void {
  try { localStorage.setItem(ALERTS_STORAGE_KEY, String(value)); } catch { /* noop */ }
}

function nowInSeconds(): number {
  return secondsSinceLocalMidnight();
}

export interface ActiveTripHook {
  /** Non-null when a trip is in progress (phase !== 'idle'). */
  activeTrip: ActiveTripState | null;
  /** True as long as a trip is running (convenience alias). */
  tripActive: boolean;
  /**
   * When a session was restored from storage, whether it was minimized.
   * Null once the app has consumed / overridden the flag.
   */
  restoredMinimized: boolean | null;
  startTrip: (
    journey: Journey,
    transitAlternatives?: RouteInfo[][],
    corridorMembers?: Journey[],
  ) => void;
  /**
   * Swap the active itinerary to the corridor member that matches the line the
   * rider boarded (Moovit Switch). No-op when already on that line.
   */
  selectCorridorLine: (transitOrdinal: number, route: RouteInfo) => void;
  endTrip: () => void;
  /** Persist minimized flag for session restore after app close. */
  setMinimized: (minimized: boolean) => void;
  /** Toggle get-off alerts on/off (persisted to localStorage). */
  setAlertsEnabled: (enabled: boolean) => void;
}

/**
 * @param userLocation Shared live GPS from useAppState (continuous watch).
 * @param gpsAllowed   Whether geolocation permission is granted.
 */
export function useActiveTrip(
  userLocation: LatLon | null = null,
  gpsAllowed = true
): ActiveTripHook {
  const restored = useRef<TripSessionSnapshot | null | undefined>(undefined);
  if (restored.current === undefined) {
    restored.current = loadTripSession();
  }
  const initial = restored.current;

  const [journey, setJourney] = useState<Journey | null>(() => initial?.journey ?? null);
  const [legIndex, setLegIndex] = useState(0);
  const [phase, setPhase] = useState<TripPhase>(initial ? 'walking' : 'idle');
  const [progress, setProgress] = useState(0);
  const [nextAction, setNextAction] = useState<NextAction>({ title: t('Locating…'), subtitle: '' });
  const [alertsEnabled, setAlertsEnabledState] = useState<boolean>(
    () => initial?.alertsEnabled ?? loadAlertsEnabled()
  );
  const [transitAlternatives, setTransitAlternatives] = useState<RouteInfo[][] | undefined>(
    () => initial?.transitAlternatives
  );
  const [corridorMembers, setCorridorMembers] = useState<Journey[]>(
    () => initial?.corridorMembers ?? (initial?.journey ? [initial.journey] : [])
  );
  const [minimized, setMinimizedState] = useState(() => initial?.minimized ?? false);
  const [restoredMinimized] = useState<boolean | null>(() =>
    initial ? Boolean(initial.minimized) : null
  );
  const startedAtRef = useRef<number>(initial?.startedAt ?? Date.now());

  // Keep screen awake while navigating.
  useWakeLock(journey !== null);

  // Tracked buses of this trip: guidance and every time on screen follow their live
  // delay (a late bus is still "wait", not "on board", after its timetable time).
  useWatchTripLive(journeyLiveKeys(journey));
  useTripLiveVersion();

  // Mutable refs let the interval callback read the latest values without
  // stale closures while keeping the effect deps list minimal.
  const locationRef = useRef<LatLon | null>(null);
  locationRef.current = userLocation;

  const legIndexRef = useRef(legIndex);
  legIndexRef.current = legIndex;

  const journeyRef = useRef<Journey | null>(journey);
  journeyRef.current = journey;

  // Transit leg GPS says the rider is already on (pressed Start mid-ride, or
  // caught another bus of the line). Kept in a ref so the tick reads it fresh.
  const [boardedLeg, setBoardedLeg] = useState<number | null>(null);
  const boardedRef = useRef<number | null>(null);
  const samplesRef = useRef<OnRouteSample[]>([]);
  const offRouteTicksRef = useRef(0);

  // Continuous position on the ride's stop list (moving dot on the stop rail).
  const [ride, setRide] = useState<RideProgress | null>(null);
  const rideRef = useRef<{ key: string; state: RideTrackerState } | null>(null);
  const posSeenRef = useRef<{ lat: number; lon: number; at: number } | null>(null);

  /** Follow the rider along transit leg `legIdx`; null when it cannot be tracked. */
  const trackRide = useCallback((j: Journey, legIdx: number, pos: LatLon | null, nowSec: number): RideProgress | null => {
    const leg = j.legs[legIdx];
    const track = leg && leg.mode === 'transit' ? buildRideTrack(leg) : null;
    if (!leg || leg.mode !== 'transit' || !track) {
      rideRef.current = null;
      return null;
    }
    const nowMs = Date.now();
    // Prefer the raw watch reading (has a time of its own). Otherwise date the shared
    // position by when it last changed.
    let fix: RideFix | null = null;
    if (pos) {
      const seen = posSeenRef.current;
      if (!seen || seen.lat !== pos.lat || seen.lon !== pos.lon) {
        posSeenRef.current = { lat: pos.lat, lon: pos.lon, at: nowMs };
      }
      const raw = latestGpsFix();
      fix = raw && nowMs - raw.at < 60_000 ? raw : { ...pos, at: posSeenRef.current!.at };
    }
    const key = `${legIdx}|${leg.tripId ?? leg.route.index}|${track.stopAlong.length}|${Math.round(track.totalM)}`;
    const prev = rideRef.current?.key === key ? rideRef.current.state : null;
    const state = stepRideTracker(prev, track, leg, fix, nowMs, journeyRelativeNow(j, nowSec));
    rideRef.current = { key, state };
    return { legIndex: legIdx, ...rideStopPosition(track, state.alongM), source: state.source };
  }, []);

  /** Update the boarded leg from the latest GPS fix; returns the current value. */
  const detectBoarded = useCallback((j: Journey, fromLeg: number, pos: LatLon | null): number | null => {
    let boarded = boardedRef.current;
    if (boarded != null && boarded < fromLeg) boarded = null; // that ride is over
    if (boarded != null && pos) {
      // Off the line for ~30 s (got off without passing the stop's geofence,
      // or a bad first fix): hand back to the timetable.
      offRouteTicksRef.current = onRouteFix(j, boarded, pos) ? 0 : offRouteTicksRef.current + 1;
      if (offRouteTicksRef.current >= 30) {
        boarded = null;
        offRouteTicksRef.current = 0;
      }
    }
    if (pos) {
      const fix = findOnRouteLeg(j, Math.max(fromLeg, boarded != null ? boarded + 1 : fromLeg), pos);
      if (fix) {
        const nowMs = Date.now();
        if (confirmsOnboard(j, fromLeg, fix, pos, samplesRef.current, nowMs)) {
          boarded = fix.legIndex;
          samplesRef.current = [];
        } else {
          samplesRef.current = pushSample(samplesRef.current, {
            legIndex: fix.legIndex,
            alongM: fix.alongM,
            at: nowMs,
          });
        }
      }
    }
    if (boarded !== boardedRef.current) {
      boardedRef.current = boarded;
      setBoardedLeg(boarded);
    }
    return boarded;
  }, []);

  // 1-second tick: update phase, progress, and next action.
  useEffect(() => {
    if (!journey) return;

    const tick = () => {
      const planned = journeyRef.current;
      if (!planned) return;
      const j = liveJourney(planned);
      const nowSec = nowInSeconds();
      const pos = locationRef.current;
      const boarded = detectBoarded(j, legIndexRef.current, pos);
      let tracked = trackRide(j, boarded ?? legIndexRef.current, pos, nowSec);
      const { legIndex: newLegIdx, phase: newPhase } = resolveActiveLeg(
        j,
        legIndexRef.current,
        pos,
        nowSec,
        boarded,
        tracked && tracked.legIndex === boarded ? tracked.cursor : null
      );
      setLegIndex(newLegIdx);
      setPhase(newPhase);
      // Moved on to another leg this tick: start following that one.
      if (tracked?.legIndex !== newLegIdx) tracked = trackRide(j, newLegIdx, pos, nowSec);
      const riding = tracked != null && (newPhase === 'onboard' || newPhase === 'alight');
      const rideNow = riding ? tracked : null;
      setRide((old) =>
        old?.legIndex === rideNow?.legIndex &&
        old?.pos === rideNow?.pos &&
        old?.atStop === rideNow?.atStop &&
        old?.cursor === rideNow?.cursor
          ? old
          : rideNow
      );
      const prog = rideNow ? rideNow.fraction : computeLegProgress(j, newLegIdx, pos, nowSec);
      setProgress(prog);
      setNextAction(
        buildNextAction(
          j,
          newLegIdx,
          newPhase,
          nowSec,
          prog,
          pos,
          boarded === newLegIdx,
          rideNow ? rideNow.cursor : null
        )
      );
    };

    tick(); // immediate first tick
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [journey, detectBoarded, trackRide]); // restart only when a new journey starts or trip ends

  const persist = useCallback(
    (
      j: Journey | null,
      alts: RouteInfo[][] | undefined,
      members: Journey[],
      isMinimized: boolean,
      alerts: boolean
    ) => {
      if (!j) {
        clearTripSession();
        return;
      }
      saveTripSession({
        journey: j,
        transitAlternatives: alts,
        corridorMembers: members.length > 0 ? members : [j],
        minimized: isMinimized,
        startedAt: startedAtRef.current,
        alertsEnabled: alerts,
      });
    },
    []
  );

  const startTrip = useCallback((
    planned: Journey,
    alts?: RouteInfo[][],
    members?: Journey[],
  ) => {
    // Stored as planned (timetable); live delays are applied on top each tick.
    const j = liveJourney(planned);
    const nowSec = nowInSeconds();
    const pos = locationRef.current;
    boardedRef.current = null;
    samplesRef.current = [];
    rideRef.current = null;
    setRide(null);
    const boarded = detectBoarded(j, 0, pos);
    const { legIndex: startLeg, phase: startPhase } = resolveActiveLeg(j, 0, pos, nowSec, boarded);
    const prog = computeLegProgress(j, startLeg, pos, nowSec);
    const memberList = members && members.length > 0 ? members : [planned];
    startedAtRef.current = Date.now();
    setJourney(planned);
    setLegIndex(startLeg);
    setPhase(startPhase);
    setProgress(prog);
    setNextAction(buildNextAction(j, startLeg, startPhase, nowSec, prog, pos, boarded === startLeg));
    setTransitAlternatives(alts);
    setCorridorMembers(memberList);
    setMinimizedState(false);
    persist(planned, alts, memberList, false, alertsEnabled);
  }, [alertsEnabled, detectBoarded, persist]);

  const selectCorridorLine = useCallback((transitOrdinal: number, route: RouteInfo) => {
    const current = journeyRef.current;
    if (!current) return;
    if (journeyHasCorridorRoute(current, transitOrdinal, route)) return;
    const match = findCorridorMember(corridorMembers, transitOrdinal, route);
    if (!match) return;
    setJourney(match);
    persist(match, transitAlternatives, corridorMembers, minimized, alertsEnabled);
  }, [alertsEnabled, corridorMembers, minimized, persist, transitAlternatives]);

  const endTrip = useCallback(() => {
    // Clear the ref immediately so a same-tick setMinimized / persist
    // (e.g. App handleEndTrip) cannot re-save the session after clearTripSession.
    journeyRef.current = null;
    setJourney(null);
    setPhase('idle');
    setLegIndex(0);
    boardedRef.current = null;
    samplesRef.current = [];
    setBoardedLeg(null);
    rideRef.current = null;
    setRide(null);
    setProgress(0);
    setNextAction({ title: t('Locating…'), subtitle: '' });
    setTransitAlternatives(undefined);
    setCorridorMembers([]);
    setMinimizedState(false);
    clearTripSession();
  }, []);

  const setMinimized = useCallback((value: boolean) => {
    setMinimizedState(value);
    const j = journeyRef.current;
    if (!j) return;
    persist(j, transitAlternatives, corridorMembers, value, alertsEnabled);
  }, [alertsEnabled, corridorMembers, persist, transitAlternatives]);

  const setAlertsEnabled = useCallback((enabled: boolean) => {
    setAlertsEnabledState(enabled);
    saveAlertsEnabled(enabled);
    const j = journeyRef.current;
    if (j) persist(j, transitAlternatives, corridorMembers, minimized, enabled);
  }, [corridorMembers, minimized, persist, transitAlternatives]);

  // Keep session snapshot fresh when the active journey changes (corridor swap).
  useEffect(() => {
    if (!journey) return;
    persist(journey, transitAlternatives, corridorMembers, minimized, alertsEnabled);
  }, [journey, transitAlternatives, corridorMembers, minimized, alertsEnabled, persist]);

  const tripActive = journey !== null && phase !== 'idle';

  const activeTrip: ActiveTripState | null =
    tripActive && journey
      ? {
          journey,
          liveJourney: liveJourney(journey),
          phase,
          legIndex,
          progress,
          nextAction,
          gpsAllowed,
          position: userLocation,
          alertsEnabled,
          transitAlternatives,
          boarded: boardedLeg,
          ride,
        }
      : null;

  return {
    activeTrip,
    tripActive,
    restoredMinimized,
    startTrip,
    selectCorridorLine,
    endTrip,
    setMinimized,
    setAlertsEnabled,
  };
}
