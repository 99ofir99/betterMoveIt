/**
 * Application state and side effects.
 *
 * Everything that is not rendering lives here: geolocation, debounced search,
 * planning, selection, and persistence of recent places. Components only read
 * state and call actions.
 */

import { arriveBySearchStart, rankForArriveBy } from './arriveBy';
import { israelClock } from './format';
import { journeyHasDeparted, markNextDay, tagServiceDate } from './journeyStale';
import { journeyLiveKeys, liveJourney } from './liveJourney';
import { watchTripLive } from './tripLive';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { journeyLines } from './suggestedLines';
import { HISTORY_CLEARED_EVENT, saveHistoryEntry } from './history';
import { loadSettings } from './settings';
import { dedupeJourneys, dedupePlaces, dedupeSearchResults } from './dedupeSearch';
import { enrichWalkGeometries } from './enrichWalkGeometries';
import { fillWalkEndpoints } from './journeyMap';
import { normalizeJourneys } from './journeyTiming';
import { haversine } from './tripGuidance';
import { useStableLatLon } from './useStableLatLon';
import { useWatchLocation } from './useWatchLocation';
import type {
  Journey,
  LatLon,
  PlanResponse,
  Place,
  SearchResult,
  Stop,
  TransitLeg,
} from '../types';
import { t } from './i18n';
import { photonSearchDirect } from './photonDirect';
import { combinePlaces, smartPlaceSearch, type SmartPlaces } from './smartPlaces';

export type Panel = 'plan' | 'journeys' | 'stop';

interface PlanState {
  journeys: Journey[];
  loading: boolean;
  error: string | null;
  elapsedMs: number | null;
  reason?: string;
}

/** Start and destination this close together count as the same place. */
const SAME_PLACE_M = 60;

const DEFAULT_CENTER: LatLon = { lat: 32.0853, lon: 34.7818 }; // Tel Aviv

function todayPlanDate(): string {
  // Feed date in Israel, not the device calendar (a phone abroad / just past midnight
  // in another zone would otherwise plan for the wrong service day).
  return israelClock().isoDate;
}

/** YYYY-MM-DD from HTML date input → YYYYMMDD for the planner API. */
export function planDateToApi(isoDate: string): string {
  return isoDate.replace(/-/g, '');
}

/**
 * Planner response → the journeys the results list shows: service day / tomorrow
 * stamps, straight walk endpoints, duplicates merged, timings normalised.
 */
export function preparePlanJourneys(res: PlanResponse, o: LatLon, d: LatLon): Journey[] {
  let list = res.journeys;
  if (res.serviceDate) list = tagServiceDate(list, res.serviceDate);
  if (res.nextDay) list = markNextDay(list);
  for (const journey of list) fillWalkEndpoints(journey, o, d);
  return normalizeJourneys(dedupeJourneys(list));
}

export function useAppState(opts?: { watchLocation?: boolean }) {
  const watchLocation = opts?.watchLocation !== false;
  const [panel, setPanel] = useState<Panel>('plan');
  const [from, setFrom] = useState<Place | null>(null);
  const [to, setTo] = useState<Place | null>(null);
  const [selectedJourney, setSelectedJourney] = useState<number>(0);
  const [plan, setPlan] = useState<PlanState>({ journeys: [], loading: false, error: null, elapsedMs: null });
  const [selectedStop, setSelectedStop] = useState<Stop | null>(null);
  const [userLocation, setUserLocation] = useState<LatLon | null>(null);
  const [locating, setLocating] = useState(false);
  const [center, setCenter] = useState<LatLon>(DEFAULT_CENTER);
  const [gpsAllowed, setGpsAllowed] = useState(true);

  // Continuous GPS (Moovit): keep blue-dot / origin / frequent-card fresh without tapping Locate.
  const watched = useWatchLocation(watchLocation);
  const [recent, setRecent] = useState<Place[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('bmi.recent') ?? '[]');
    } catch {
      return [];
    }
  });
  const [when, setWhen] = useState<'now' | 'leave'>('now');
  const [departTime, setDepartTime] = useState<string>('');
  /** HH:MM the user asked to arrive by (null for depart-now / depart-at plans). */
  const [arriveByTime, setArriveByTime] = useState<string | null>(null);
  const [planDate, setPlanDate] = useState<string>(todayPlanDate);
  const requestRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const onCleared = () => setRecent([]);
    window.addEventListener(HISTORY_CLEARED_EVENT, onCleared);
    return () => window.removeEventListener(HISTORY_CLEARED_EVENT, onCleared);
  }, []);

  // Persist recents so the app is useful immediately on reopen.
  useEffect(() => {
    localStorage.setItem('bmi.recent', JSON.stringify(recent.slice(0, 6)));
  }, [recent]);

  // Mirror watchPosition into canonical userLocation.
  useEffect(() => {
    // A denied permission never yields a location, so track it on its own.
    setGpsAllowed(watched.allowed);
    if (!watched.location) return;
    setUserLocation(watched.location);
  }, [watched.location?.lat, watched.location?.lon, watched.allowed]);

  // Keep "My location" origin coords in sync when the user walks (label stays until reverse-geocode).
  useEffect(() => {
    if (!userLocation || !from) return;
    const dLat = Math.abs(from.lat - userLocation.lat);
    const dLon = Math.abs(from.lon - userLocation.lon);
    const isMyLoc =
      /my location|current location|מיקום נוכחי/i.test(from.label) ||
      (dLat < 0.0008 && dLon < 0.0008);
    if (!isMyLoc) return;
    // Only update when moved ~25m+ to avoid thrashing.
    if (dLat < 0.00025 && dLon < 0.00025) return;
    setFrom((prev) =>
      prev ? { ...prev, lat: userLocation.lat, lon: userLocation.lon } : prev
    );
  }, [userLocation?.lat, userLocation?.lon, from?.lat, from?.lon, from?.label]);

  const rememberPlace = useCallback((p: Place) => {
    setRecent((prev) => dedupePlaces([p, ...prev]).slice(0, 6));
  }, []);

  const locate = useCallback(async () => {
    if (!navigator.geolocation) {
      setPlan((p) => ({ ...p, error: t('Location is not available on this device.') }));
      return null;
    }
    setLocating(true);
    try {
      const pos = await new Promise<GeolocationPosition>((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 12000,
          // Explicit recenter should not reuse a stale cached fix.
          maximumAge: 0,
        })
      );
      const loc = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      setUserLocation(loc);
      setCenter(loc);
      setGpsAllowed(true);
      return loc;
    } catch (err) {
      if ((err as GeolocationPositionError)?.code === 1) setGpsAllowed(false);
      setPlan((p) => ({ ...p, error: t('Could not get your location. Check permissions.') }));
      return null;
    } finally {
      setLocating(false);
    }
  }, []);

  /** Fill "from" with the device position, reverse-geocoded when possible. */
  const useMyLocationAsOrigin = useCallback(async (): Promise<Place | null> => {
    const loc = userLocation ?? (await locate());
    if (!loc) return null;
    // Return at once: waiting on the reverse geocoder (Nominatim) held every
    // "plan from my location" tap for 1-2 s. The street name fills in afterwards.
    const place: Place = { label: t('My location'), lat: loc.lat, lon: loc.lon };
    setFrom(place);
    void api
      .reverseGeocode(loc.lat, loc.lon)
      .then((name) => {
        if (!name) return;
        const named: Place = { ...place, label: name };
        setFrom((prev) => (prev && prev.lat === loc.lat && prev.lon === loc.lon ? named : prev));
        rememberPlace(named);
      })
      .catch(() => undefined);
    return place;
  }, [locate, rememberPlace, userLocation]);

  const selectPlace = useCallback(
    (place: Place, slot: 'from' | 'to') => {
      if (slot === 'from') setFrom(place);
      else setTo(place);
      rememberPlace(place);
      setCenter({ lat: place.lat, lon: place.lon });
    },
    [rememberPlace]
  );

  const planTrip = useCallback(
    async (
      origin?: Place | null,
      destination?: Place | null,
      opts?: {
        forceNow?: boolean;
        leaveAt?: string;
        leaveDate?: string;
        /** Desired arrival HH:MM — we leave ~2h earlier then pick closest arrival. */
        arriveBy?: string;
        arriveDate?: string;
        /** Roll to next calendar day when today's plan is empty (default true for "now"). */
        allowNextDay?: boolean;
        /** Shown at once while the real plan loads (home card's already-planned trip). */
        seed?: Journey[];
      }
    ) => {
      const o = origin ?? from;
      const d = destination ?? to;
      if (!o || !d) return;

      let effectiveWhen: 'now' | 'leave' = opts?.forceNow
        ? 'now'
        : opts?.leaveAt || opts?.arriveBy
          ? 'leave'
          : when;

      if (opts?.forceNow) setWhen('now');
      if (opts?.leaveAt) {
        setWhen('leave');
        setDepartTime(opts.leaveAt.length === 5 ? opts.leaveAt : opts.leaveAt.slice(0, 5));
      }
      if (opts?.leaveDate) setPlanDate(opts.leaveDate);
      let leaveAtOpt = opts?.leaveAt;
      let leaveDateOpt = opts?.leaveDate;
      const arriveByOpt = opts?.arriveBy;
      setArriveByTime(arriveByOpt ?? null);

      if (arriveByOpt) {
        setWhen('leave');
        // Seed depart ~2h before desired arrival so RAPTOR still finds candidates.
        leaveAtOpt = arriveBySearchStart(arriveByOpt);
        leaveDateOpt = opts?.arriveDate ?? opts?.leaveDate;
        setDepartTime(leaveAtOpt);
        if (leaveDateOpt) setPlanDate(leaveDateOpt);
        effectiveWhen = 'leave';
      }

      requestRef.current?.abort();
      const ctrl = new AbortController();
      requestRef.current = ctrl;

      // Start and destination are the same spot: nothing to plan, say so instead of
      // "no route found" (or a "0 min" walk card).
      if (haversine(o, d) <= SAME_PLACE_M) {
        setPlan({ journeys: [], loading: false, error: null, elapsedMs: null, reason: 'same_place' });
        setPanel('journeys');
        setSelectedJourney(0);
        return;
      }

      setPlan({ journeys: opts?.seed ?? [], loading: true, error: null, elapsedMs: null });
      setPanel('journeys');
      setSelectedJourney(0);

      try {
        const leaveTime = leaveAtOpt ?? departTime;
        const leaveDate = leaveDateOpt ?? planDate;
        const timeParam =
          effectiveWhen === 'leave' && leaveTime
            ? leaveTime.length === 5
              ? `${leaveTime}:00`
              : leaveTime
            : undefined;
        const dateParam =
          effectiveWhen === 'leave' && leaveDate ? planDateToApi(leaveDate) : undefined;
        const settings = loadSettings();
        const planOpts = {
          ...(dateParam ? { date: dateParam } : {}),
          ...(timeParam ? { time: timeParam } : {}),
          // The server searches backwards from the wanted arrival.
          ...(arriveByOpt ? { arriveBy: arriveByOpt } : {}),
          maxWalk: settings.maxWalkM,
        };
        // The full answer takes 4-15 s on the small server; the soonest option alone
        // takes under a second. Show that one first, the full list replaces it.
        let fullDone = false;
        if (!arriveByOpt && !opts?.seed?.length) {
          void api
            .plan(o, d, { ...planOpts, quick: true }, ctrl.signal)
            .then((q) => {
              if (fullDone || ctrl.signal.aborted || !q.journeys.length) return;
              let first = q.serviceDate ? tagServiceDate(q.journeys, q.serviceDate) : q.journeys;
              if (q.nextDay) first = markNextDay(first);
              for (const journey of first) fillWalkEndpoints(journey, o, d);
              const shown = normalizeJourneys(dedupeJourneys(first));
              setPlan((prev) => (prev.loading ? { ...prev, journeys: shown } : prev));
            })
            .catch(() => {});
        }
        let res: PlanResponse;
        try {
          res = await api.plan(o, d, planOpts, ctrl.signal);
        } finally {
          fullDone = true;
        }
        if (ctrl.signal.aborted) return;

        // Late night / no more service today → roll to tomorrow so cards still show a bus.
        const allowNext =
          opts?.allowNextDay !== false &&
          (effectiveWhen === 'now' || opts?.forceNow) &&
          res.journeys.length === 0 &&
          // No stops near either end: tomorrow won't help either.
          res.reason !== 'no_stops_nearby';
        if (allowNext) {
          // Tomorrow in Israel (feed date), not on the device's calendar.
          const [ty, tm, td] = israelClock().isoDate.split('-').map(Number);
          const tomorrow = new Date(Date.UTC(ty, tm - 1, td + 1));
          const y = tomorrow.getUTCFullYear();
          const m = String(tomorrow.getUTCMonth() + 1).padStart(2, '0');
          const day = String(tomorrow.getUTCDate()).padStart(2, '0');
          res = await api.plan(
            o,
            d,
            {
              date: `${y}${m}${day}`,
              time: '04:00:00',
              maxWalk: settings.maxWalkM,
            },
            ctrl.signal
          );
          if (ctrl.signal.aborted) return;
          res = { ...res, nextDay: true, reason: res.journeys.length ? undefined : 'no_service_soon' };
        }
        // Tomorrow's trips carry clock times that look like the past today.
        if (res.serviceDate) res = { ...res, journeys: tagServiceDate(res.journeys, res.serviceDate) };
        if (res.nextDay) res = { ...res, journeys: markNextDay(res.journeys) };

        // Arrive-by: keep journeys that land closest to the desired arrival.
        if (arriveByOpt && res.journeys.length > 1) {
          res = { ...res, journeys: rankForArriveBy(res.journeys, arriveByOpt) };
        }

        // Walk endpoints for straight-line map paths. OSRM foot geometry is slow
        // (public router often ~10s) — never block journey cards on it.
        for (const journey of res.journeys) {
          fillWalkEndpoints(journey, o, d);
        }

        if (ctrl.signal.aborted) return;
        const journeys = normalizeJourneys(dedupeJourneys(res.journeys));
        setPlan({
          journeys,
          loading: false,
          error: null,
          elapsedMs: res.elapsedMs ?? null,
          reason: res.reason,
        });
        const best = journeys[0];
        const routeNames =
          best?.routes?.filter(Boolean) ??
          best?.legs
            .filter((leg): leg is TransitLeg => leg.mode === 'transit')
            .flatMap((leg) => [leg.route.shortName, leg.route.displayName].filter(Boolean)) ??
          [];
        saveHistoryEntry({
          from: o,
          to: d,
          durationSec: best?.durationSec,
          transfers: best?.transfers,
          routes: [...new Set(routeNames)],
          lines: journeyLines(best),
        });

        void enrichWalkGeometries(journeys, ctrl.signal).then((changed) => {
          if (!changed || ctrl.signal.aborted) return;
          setPlan((prev) =>
            prev.loading || prev.journeys !== journeys
              ? prev
              : { ...prev, journeys: journeys.map((j) => ({ ...j, legs: [...j.legs] })) }
          );
        });
      } catch (e) {
        if (ctrl.signal.aborted || (e as Error).name === 'AbortError') return;
        // Raw fetch errors ("Failed to fetch", "502 Bad Gateway for /api/plan") mean
        // nothing to a rider; keep the cause for the results screen to word it.
        const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
        setPlan({
          journeys: [],
          loading: false,
          error: offline ? 'offline' : 'failed',
          elapsedMs: null,
        });
      }
    },
    [departTime, from, planDate, to, when]
  );

  // "Depart now" results left open go stale: once a listed bus has left, plan again
  // from the current time (checked every 30 s and when the app comes back to front).
  const planTripRef = useRef(planTrip);
  planTripRef.current = planTrip;
  /** At most one automatic re-plan a minute, so a skewed device clock can't loop. */
  const lastAutoReplanRef = useRef(0);
  useEffect(() => {
    if (when !== 'now' || panel !== 'journeys' || plan.loading || plan.journeys.length === 0) {
      return;
    }
    const journeys = plan.journeys;
    // Tracked buses: "left" means the bus really left the stop, not its timetable time,
    // so a late bus stays on the list while it is still coming.
    const unwatch = watchTripLive(journeys.map((j) => journeyLiveKeys(j)[0] ?? null));
    const check = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastAutoReplanRef.current < 60_000) return;
      if (journeys.some((j) => journeyHasDeparted(liveJourney(j)))) {
        lastAutoReplanRef.current = Date.now();
        void planTripRef.current(undefined, undefined, { forceNow: true });
      }
    };
    check();
    const id = window.setInterval(check, 30_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      unwatch();
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', check);
    };
  }, [when, panel, plan.loading, plan.journeys]);

  const swapEnds = useCallback(() => {
    setFrom(to);
    setTo(from);
  }, [from, to]);

  const openStop = useCallback((stop: Stop) => {
    setSelectedStop(stop);
    setPanel('stop');
    setCenter({ lat: stop.lat, lon: stop.lon });
  }, []);

  const clearStop = useCallback(() => {
    setSelectedStop(null);
    // Prefer returning to results when a plan is still loaded.
    setPanel(plan.journeys.length > 0 ? 'journeys' : 'plan');
  }, [plan.journeys.length]);

  /** Leave results and return to the home / idle planner (keeps origin). */
  const resetPlan = useCallback(() => {
    // A plan still in flight must not fill the results back in after Back.
    requestRef.current?.abort();
    setPlan({ journeys: [], loading: false, error: null, elapsedMs: null });
    setPanel('plan');
  }, []);

  /**
   * Show a plan fetched elsewhere (Earlier / Later found it ahead of time) as if
   * it had been searched for "leave at {leaveAt} on {leaveDate}".
   */
  const adoptPlan = useCallback(
    (journeys: Journey[], at: { leaveAt: string; leaveDate: string; reason?: string }) => {
      requestRef.current?.abort();
      setWhen('leave');
      setDepartTime(at.leaveAt);
      setPlanDate(at.leaveDate);
      setArriveByTime(null);
      setPlan({ journeys, loading: false, error: null, elapsedMs: null, reason: at.reason });
      setPanel('journeys');
      setSelectedJourney(0);
    },
    []
  );

  /** Clear destination and results — full reset toward a new trip. */
  const clearDestination = useCallback(() => {
    requestRef.current?.abort();
    setTo(null);
    setPlan({ journeys: [], loading: false, error: null, elapsedMs: null });
    setPanel('plan');
  }, []);

  return useMemo(
    () => ({
      panel,
      setPanel,
      from,
      to,
      selectedJourney,
      setSelectedJourney,
      plan,
      selectedStop,
      userLocation,
      gpsAllowed,
      locating,
      center,
      setCenter,
      recent,
      when,
      setWhen,
      departTime,
      arriveByTime,
      setDepartTime,
      planDate,
      setPlanDate,
      locate,
      useMyLocationAsOrigin,
      selectPlace,
      setFrom,
      setTo,
      planTrip,
      swapEnds,
      openStop,
      clearStop,
      resetPlan,
      clearDestination,
      adoptPlan,
    }),
    [
      panel,
      from,
      to,
      selectedJourney,
      plan,
      selectedStop,
      userLocation,
      gpsAllowed,
      locating,
      center,
      recent,
      when,
      departTime,
      arriveByTime,
      planDate,
      locate,
      useMyLocationAsOrigin,
      selectPlace,
      planTrip,
      swapEnds,
      openStop,
      clearStop,
      resetPlan,
      clearDestination,
      adoptPlan,
    ]
  );
}

export type AppState = ReturnType<typeof useAppState>;

/** Debounced stop + place search used by the place inputs. */
export function useStopSearch(query: string, bias?: { lat: number; lon: number } | null, delayMs = 180) {
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  // Live GPS updates every ~1s; keep bias stable so results don't reshuffle.
  const stableBias = useStableLatLon(bias ?? null);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 1) {
      setResults([]);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setLoading(true);
      // Three sources, each shown as it arrives (stops from our server first, then
      // places): a slow or sleeping source never holds back the others.
      let stops: SearchResult[] = [];
      let server: SearchResult[] = [];
      let direct: SearchResult[] = [];
      let smart: SmartPlaces = { addresses: [], near: [] };
      let pending = 0;
      const show = () => {
        if (ctrl.signal.aborted) return;
        const stopKeys = new Set(stops.map((s) => `${s.lat?.toFixed(4)},${s.lon?.toFixed(4)}`));
        const uniquePlaces = combinePlaces(trimmed, { smart, server, photon: direct }).filter(
          (p) => !stopKeys.has(`${p.lat?.toFixed(4)},${p.lon?.toFixed(4)}`)
        );
        setResults(dedupeSearchResults([...stops, ...uniquePlaces]));
      };
      const run = <T,>(p: Promise<T>, put: (r: T) => void) => {
        pending += 1;
        p.then((r) => {
          put(r);
          show();
        })
          .catch(() => {})
          .finally(() => {
            pending -= 1;
            if (pending === 0 && !ctrl.signal.aborted) setLoading(false);
          });
      };
      run(api.searchStops(trimmed, stableBias, ctrl.signal), (r) => (stops = r));
      if (trimmed.length >= 2) {
        run(api.geocodeSearch(trimmed, stableBias, ctrl.signal), (r) => (server = r));
        run(photonSearchDirect(trimmed, stableBias, ctrl.signal), (r) => (direct = r));
        run(smartPlaceSearch(trimmed, stableBias, ctrl.signal), (r) => (smart = r));
      }
    }, delayMs);

    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query, stableBias?.lat, stableBias?.lon, delayMs]);

  return { results, loading };
}

/** Debounced reverse geocoding for a map-picked point. */
export function useReverseGeocode(point: LatLon | null) {
  const [label, setLabel] = useState<string>('');
  useEffect(() => {
    if (!point) {
      setLabel('');
      return;
    }
    const ctrl = new AbortController();
    api.reverseGeocode(point.lat, point.lon, ctrl.signal).then((n) => {
      if (!ctrl.signal.aborted) setLabel(n);
    });
    return () => ctrl.abort();
  }, [point?.lat, point?.lon]);
  return label;
}
