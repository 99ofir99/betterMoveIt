/**
 * Logic hook — determines the user's most-likely frequent destination
 * (top saved place, then most recent trip history), plans a quick route
 * from their current location, and derives display-ready values.
 *
 * Visual rendering lives in FrequentDestinationCard.tsx.
 */

import { useEffect, useRef, useState } from 'react';
import { loadFavorites } from './favorites';
import { loadHistory } from './history';
import { api } from './api';
import { normalizeJourneyTiming } from './journeyTiming';
import { sortJourneys } from './sort';
import { legBoardingEta } from './boardingEta';
import { journeyLiveKeys, liveJourney } from './liveJourney';
import { tripLiveKey } from './tripLive';
import { minutesUntilDepart, secondsSinceLocalMidnight } from './format';
import { dayOffsetOf, journeyHasDeparted, markNextDay, tagServiceDate } from './journeyStale';
import type { Journey, LatLon, PlanResponse, Place, TransitLeg } from '../types';
import type { FrequentDestResult } from '../components/home/types';
import { getLocale } from './i18n';
import { isAtDestination, pickFrequentDestination } from './atDestination';
import { loadHomeCardTrip, saveHomeCardTrip } from './homeCardCache';

/** How long the card waits for a GPS fix before falling back to the first saved place. */
const LOCATION_WAIT_MS = 8000;

/** ~50m — ignore GPS jitter so we don't abort / re-plan on every watch tick. */
const REPLAN_DELTA = 0.00045;

/** Seconds from midnight, Israel time (feed clock). */
function nowSeconds(): number {
  return secondsSinceLocalMidnight();
}

/** Format seconds-from-midnight as "h:mm AM/PM". */
function fmtArrival(secs: number): string {
  const h = Math.floor(secs / 3600) % 24;
  const m = Math.floor((secs % 3600) / 60);
  if (getLocale() === 'he') return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${h12}:${String(m).padStart(2, '0')} ${period}`;
}

/** Planned rides' live delays from the server, applied to the journey (see liveJourney.ts). */
async function withLiveDelays(journey: Journey, signal?: AbortSignal): Promise<Journey> {
  const keys = journeyLiveKeys(journey).filter((k): k is string => Boolean(k));
  if (keys.length === 0) return journey;
  try {
    const lives = await api.tripsLive(keys, signal);
    const byKey = new Map(lives.map((l) => [`${l.trip}@${l.at}`, l]));
    return liveJourney(journey, (leg) => byKey.get(tripLiveKey(leg) ?? ''));
  } catch {
    return journey;
  }
}

/**
 * Derive display values from a journey (with live delays applied when known).
 * "Leaves in" is the planned bus at its boarding stop, the same time the results
 * card and the route details show; a walk-only trip uses its own start.
 */
function deriveDisplay(
  journey: Journey
): Pick<
  FrequentDestResult,
  | 'leavesInMin'
  | 'leavesTomorrow'
  | 'leavesDepartureSec'
  | 'leavesLive'
  | 'leavesConfidence'
  | 'leavesSource'
  | 'arriveLabel'
  | 'durationMin'
  | 'boardingStop'
> {
  const now = nowSeconds();
  const firstTransit = journey.legs.find((l): l is TransitLeg => l.mode === 'transit');
  const boarding = firstTransit ? legBoardingEta(firstTransit, now) : null;
  const scheduled = minutesUntilDepart(journey.departSeconds, now, dayOffsetOf(journey));
  const leavesInMin = boarding ? boarding.minutes : scheduled.minutes;
  const leavesDepartureSec = boarding ? boarding.departure : journey.departSeconds;
  const leavesLive = Boolean(boarding?.live);
  const leavesConfidence = boarding?.confidence ?? 'none';
  const leavesSource = boarding?.source ?? 'schedule';
  const arriveLabel = fmtArrival(journey.arrivalSeconds);
  const durationMin = Math.round(journey.durationSec / 60);
  const boardingStop = firstTransit?.fromName ?? null;

  return {
    leavesInMin,
    leavesTomorrow: Boolean(journey.nextDay),
    leavesDepartureSec,
    leavesLive,
    leavesConfidence,
    leavesSource,
    arriveLabel,
    durationMin,
    boardingStop,
  };
}

const emptyDerived = {
  leavesInMin: null,
  leavesDepartureSec: null,
  leavesLive: false,
  leavesConfidence: 'none' as const,
  leavesSource: 'schedule' as const,
  arriveLabel: null,
  durationMin: null,
  boardingStop: null,
};

function placeKey(p: Place): string {
  return `${p.lat},${p.lon}`;
}

/** Same rides at the same times (a quick and a full plan of one trip). */
function sameTrip(a: Journey, b: Journey | null): boolean {
  if (!b) return false;
  const key = (j: Journey) =>
    j.legs
      .map((l) => (l.mode === 'transit' ? `${l.route.index ?? l.route.shortName}@${l.departure}` : 'w'))
      .join('>') + `|${j.arrivalSeconds}`;
  return key(a) === key(b);
}

function samePlace(a: Place, b: Place): boolean {
  return a.lat === b.lat && a.lon === b.lon && a.label === b.label;
}

/**
 * Returns the user's most likely frequent destination and a quick trip plan.
 * @param userLocation Current GPS position (null while still locating).
 * @param tick         Increment to force a refresh (e.g. after editing favorites).
 */
export function useFrequentDestination(
  userLocation: LatLon | null,
  tick = 0,
): FrequentDestResult | null {
  const [result, setResult] = useState<FrequentDestResult | null>(null);
  /** Origin used for planning — only advances when GPS moves ~50m+. */
  const [planOrigin, setPlanOrigin] = useState<LatLon | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** Saved places a short walk from `origin` (see the "already there" check). */
  const walkableRef = useRef<{ origin: string; keys: Set<string> }>({ origin: '', keys: new Set() });
  const [skipTick, setSkipTick] = useState(0);
  const journeyRef = useRef<Journey | null>(null);
  /** `journeyRef`'s journey with live delays applied, and which journey it was made from. */
  const liveRef = useRef<Journey | null>(null);
  const liveOf = useRef<Journey | null>(null);
  /** Bumped when the planned bus has left, so the card plans again from now. */
  const [replan, setReplan] = useState(0);
  const lastReplanRef = useRef(0);
  /** At most one automatic re-plan a minute, so a skewed device clock can't loop. */
  const requestReplan = () => {
    if (Date.now() - lastReplanRef.current < 60_000) return;
    lastReplanRef.current = Date.now();
    setReplan((n) => n + 1);
  };

  // While there is no fix yet the card shows a skeleton, not a guessed
  // destination (the user may be standing at it). Give up after a while.
  const [locationWaitOver, setLocationWaitOver] = useState(false);
  useEffect(() => {
    if (userLocation) return;
    const id = window.setTimeout(() => setLocationWaitOver(true), LOCATION_WAIT_MS);
    return () => window.clearTimeout(id);
  }, [userLocation == null]);

  // Stabilize GPS so continuous watchPosition updates don't thrash planning.
  useEffect(() => {
    if (!userLocation) {
      setPlanOrigin(null);
      return;
    }
    setPlanOrigin((prev) => {
      if (
        !prev ||
        Math.abs(prev.lat - userLocation.lat) >= REPLAN_DELTA ||
        Math.abs(prev.lon - userLocation.lon) >= REPLAN_DELTA
      ) {
        return { lat: userLocation.lat, lon: userLocation.lon };
      }
      return prev;
    });
  }, [userLocation?.lat, userLocation?.lon]);

  useEffect(() => {
    // Candidates: saved places in order, then recent trips. Skip any place the
    // user is already at, so at home the card shows work (the next saved place).
    const favs = loadFavorites();
    // Home and Work lead, whatever was saved last: at home the card goes to Work,
    // not to the place added most recently.
    const rank = (kind: string) => (kind === 'home' ? 0 : kind === 'work' ? 1 : 2);
    const saved = [...favs.places].sort((a, b) => rank(a.kind) - rank(b.kind));
    const candidates: Place[] = [
      ...saved.map((f) => ({ label: f.label, lat: f.place.lat, lon: f.place.lon })),
      ...loadHistory().map((h) => h.to),
    ];
    // Places a plan showed to be a short walk from here count as "already there":
    // move on to the next saved place instead of dropping the card.
    const originKey = planOrigin ? `${planOrigin.lat},${planOrigin.lon}` : '';
    if (walkableRef.current.origin !== originKey) walkableRef.current = { origin: originKey, keys: new Set() };
    const walkable = walkableRef.current.keys;
    const dest: Place | null = pickFrequentDestination(
      candidates.filter((c) => !walkable.has(placeKey(c))),
      planOrigin,
    );

    if (!dest) {
      setResult(null);
      journeyRef.current = null;
      return;
    }

    const destSnap = dest; // capture for closure

    if (!planOrigin) {
      // No fix yet: skeleton; no fix at all: destination name with "tap to plan".
      setResult({
        place: destSnap,
        journey: null,
        loading: !locationWaitOver,
        pending: !locationWaitOver,
        ...emptyDerived,
      });
      return;
    }

    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    // Soft refresh: keep showing the last journey instead of flipping to
    // "Planning route…" when we already have a plan for this destination.
    // Reopening the app at the same spot: show the trip planned last time (its bus
    // has not left yet) right away. An older one still shows its route ("usual"),
    // without times, so the card is never empty while the server plans.
    const remembered = loadHomeCardTrip(destSnap, planOrigin);
    setResult((prev) => {
      if (prev && samePlace(prev.place, destSnap) && prev.journey && !prev.usual) {
        return prev;
      }
      if (remembered?.fresh) {
        journeyRef.current = remembered.journey;
        return { place: destSnap, journey: remembered.journey, loading: false, ...deriveDisplay(remembered.journey) };
      }
      if (remembered) {
        return {
          place: destSnap,
          journey: remembered.journey,
          loading: true,
          usual: true,
          ...emptyDerived,
          durationMin: Math.round(remembered.journey.durationSec / 60),
        };
      }
      return prev
        ? { ...prev, place: destSnap, loading: true }
        : {
            place: destSnap,
            journey: null,
            loading: true,
            ...emptyDerived,
          };
    });

    const pickJourney = (res: PlanResponse): Journey | null => {
      // Fastest = earliest arrival (same default as results).
      const planned = res.serviceDate
        ? tagServiceDate(res.journeys, res.serviceDate)
        : res.nextDay
          ? markNextDay(res.journeys)
          : res.journeys;
      return sortJourneys(planned.map(normalizeJourneyTiming), 'fastest')[0] ?? null;
    };

    /** Show a planned trip at once (timetable), then its live delay when that lands. */
    const show = async (journey: Journey | null): Promise<'shown' | 'skipped'> => {
      if (isAtDestination(planOrigin, destSnap, journey)) {
        journeyRef.current = null;
        walkable.add(placeKey(destSnap));
        setSkipTick((n) => n + 1);
        return 'skipped';
      }
      journeyRef.current = journey;
      if (journey) {
        saveHomeCardTrip({ place: destSnap, origin: planOrigin, journey, savedAt: Date.now() });
      }
      const derived = journey ? deriveDisplay(journey) : { ...emptyDerived };
      setResult({ place: destSnap, journey, loading: false, ...derived });
      if (!journey) return 'shown';
      const live = await withLiveDelays(journey, ctrl.signal);
      if (ctrl.signal.aborted || journeyRef.current !== journey) return 'shown';
      liveRef.current = live;
      liveOf.current = journey;
      setResult((prev) =>
        prev && prev.journey === journey ? { ...prev, ...deriveDisplay(live) } : prev
      );
      return 'shown';
    };

    // Two steps: a quick plan (only the soonest arrival, ~10x less server work) fills
    // the card in about a second; the full plan follows and replaces it only if it
    // found a better trip. The full plan also warms the server cache, so tapping the
    // card opens the results at once.
    void (async () => {
      let quickJourney: Journey | null = null;
      let quickShown = false;
      try {
        const quick = await api.plan(planOrigin, destSnap, { quick: true }, ctrl.signal);
        if (ctrl.signal.aborted) return;
        quickJourney = pickJourney(quick);
        if (quickJourney) {
          if ((await show(quickJourney)) === 'skipped') return;
          quickShown = true;
        }
      } catch {
        if (ctrl.signal.aborted) return;
      }
      try {
        const full = await api.plan(planOrigin, destSnap, {}, ctrl.signal);
        if (ctrl.signal.aborted) return;
        const journey = pickJourney(full);
        // Same trip as the quick answer: keep it (and its live time) as shown.
        if (quickShown && journey && sameTrip(journey, quickJourney)) return;
        if (quickShown && !journey) return;
        await show(journey);
      } catch {
        if (!ctrl.signal.aborted && !quickShown) {
          setResult((prev) =>
            prev ? { ...prev, loading: false, pending: false, ...(prev.usual ? { journey: null, usual: false } : {}) } : null
          );
        }
      }
    })();

    // Refresh the live times every 25s; re-plan only once the planned bus has left
    // (a tracked bus: when it really left the stop, which may be after its timetable time).
    const departed = () => {
      const j = journeyRef.current;
      if (!j) return false;
      const live = liveRef.current;
      return journeyHasDeparted(live && live !== j && liveOf.current === j ? live : j);
    };
    const onVisible = () => {
      if (document.visibilityState !== 'hidden' && departed()) requestReplan();
    };
    document.addEventListener('visibilitychange', onVisible);
    const refreshId = window.setInterval(() => {
      const j = journeyRef.current;
      if (!j) return;
      void withLiveDelays(j).then((live) => {
        if (journeyRef.current !== j) return;
        liveRef.current = live;
        liveOf.current = j;
        if (journeyHasDeparted(live)) {
          requestReplan();
          return;
        }
        setResult((prev) => (prev && prev.journey === j ? { ...prev, ...deriveDisplay(live) } : prev));
      });
    }, 25_000);

    return () => {
      ctrl.abort();
      window.clearInterval(refreshId);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planOrigin?.lat, planOrigin?.lon, tick, replan, locationWaitOver, skipTick]);

  return result;
}
