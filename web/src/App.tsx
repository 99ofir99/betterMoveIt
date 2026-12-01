import { useApiRetrying } from "./lib/useApiRetrying";
import { ResultsEmptyState } from "./components/results/ResultsEmptyState";
import { displayPlaceLabel } from "./lib/placeLabel";
import { fillSavedPlaceAddresses } from "./lib/placeAddress";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { preparePlanJourneys, useAppState, type AppState } from "./lib/useAppState";
import { MapCanvas } from "./components/MapCanvas";
import { JourneyList } from "./components/JourneyList";
import { StopPanel } from "./components/StopPanel";
import { BottomNavigation } from "./components/BottomNavigation";
import { FavoritesTab } from "./components/FavoritesTab";
import { LinesTab } from "./components/LinesTab";
import { NearbyTab } from "./components/NearbyTab";
import { MoreTab } from "./components/MoreTab";
import { LineDetailPanel } from "./components/LineDetailPanel";
import { GlobalSearch, type SearchTarget } from "./components/GlobalSearch";
import { MapLocationPicker, type MapPickSlot } from "./components/MapLocationPicker";
import { ServiceAlertsBanner } from "./components/ServiceAlertsBanner";
import { TripProgressSheet } from "./components/trip/TripProgressSheet";
import { ActiveTripPip } from "./components/trip/ActiveTripPip";
import { ConfirmReplaceTrip } from "./components/trip/ConfirmReplaceTrip";
import { HomeScreen } from "./components/home/HomeScreen";
import { ResultsToolbar } from "./components/results/ResultsToolbar";
import { ResultsHeader } from "./components/results/ResultsHeader";
import { PreferencesSheet } from "./components/results/PreferencesSheet";
import { useNearestStop } from "./lib/useNearestStop";
import { useBackTrap } from "./lib/useBackTrap";
import { useCompactOnScroll } from "./lib/useCompactOnScroll";
import { DepartAtSheet, type DepartAtAction } from "./components/results/DepartAtSheet";
import { DirectionsSheet } from "./components/directions/DirectionsSheet";
import { formatClock12h, israelClock, secondsSinceLocalMidnight } from "./lib/format";
import {
  absSeconds,
  findShifted,
  hasTransitJourney,
  journeyDepartAbs,
  type ShiftDir,
  type ShiftFound,
} from "./lib/shiftPlan";
import { ShiftStrip } from "./components/directions/ShiftStrip";
import { dayOffsetOf, departureDayLabel } from "./lib/journeyStale";
import { DraggableSheet } from "./components/sheet/DraggableSheet";
import type { SheetSnap } from "./components/sheet/types";
import { useFrequentDestination } from "./lib/useFrequentDestination";
import { api } from "./lib/api";
import { saveNearbyBoard } from "./lib/nearbyBoardCache";
import {
  loadSettings,
  saveSettings,
  SETTINGS_CHANGED_EVENT,
  type TransportPrefs,
} from "./lib/settings";
import { computeTripInsights } from "./lib/tripInsights";
import { countDisabledTransport } from "./lib/transportMode";
import { BestTimeCard } from "./components/results/BestTimeCard";
import { Icon } from "./components/icons/Icon";
import { ClockIcon } from "./components/icons";
import { useServiceAlerts } from "./lib/useServiceAlerts";
import { useVehicles } from "./lib/useVehicles";
import { useLegShapes } from "./lib/useLegShapes";
import { hideRiddenVehicle } from "./lib/hideRiddenVehicle";
import { snapVehiclesToTracks, type VehicleTrack } from "./lib/snapVehicles";
import { useActiveTrip } from "./lib/useActiveTrip";
import type { Journey, LatLon, Line, Place, Stop, TabName, VehiclePosition, VehicleRouteResponse } from "./types";
import { VehicleFocusBar } from "./components/live/VehicleFocusBar";
import { rankJourneys, type SortMode } from "./lib/sort";
import { clampJourneys } from "./lib/clampJourneys";
import { lineOptionsForSlot, narrowAlternatives } from "./lib/lineOptions";
import { requestCompassPermission, useCompassHeading } from "./lib/useCompassHeading";
import {
  ensureFavoriteLineGtfsIds,
  FAVORITES_CHANGED_EVENT,
  loadFavorites,
} from "./lib/favorites";
import { ghostJourneyRoutes } from "./lib/journeyMap";
import {
  isLiveTrackableRoute,
  journeyHasLiveTrackableLeg,
  lineKeysForNextLiveLeg,
  lineKeysFromFavoriteLines,
  liveKeyLabel,
  liveKeysForRoute,
  prioritizeVehicles,
  toPreferredKeySet,
  vehicleMatchesPreferred,
} from "./lib/prioritizeVehicles";
import { LiveToast } from "./components/live";
import type { LiveToastState } from "./components/live/types";
import type { LiveFocusRequest } from "./components/map/types";
import { t, useLocale } from './lib/i18n';

/** A line opened from a stop: the direction leaving it, and the stop to focus. */
type LineContext = { direction?: number; stop?: Stop | null };

export default function App() {
  // Re-render the whole tree when the language changes in Settings.
  const locale = useLocale();
  const state = useAppState({ watchLocation: true });
  const {
    activeTrip,
    tripActive,
    restoredMinimized,
    startTrip,
    selectCorridorLine,
    endTrip,
    setMinimized,
    setAlertsEnabled,
  } = useActiveTrip(state.userLocation, state.gpsAllowed);
  const [activeTab, setActiveTab] = useState<TabName>("directions");
  const [showSearch, setShowSearch] = useState(false);
  const [searchTarget, setSearchTarget] = useState<SearchTarget>("to");
  /** Moovit Choose Location — pick any map point as from/to (not only stops). */
  const [mapPickSlot, setMapPickSlot] = useState<MapPickSlot | null>(null);
  const [showPreferences, setShowPreferences] = useState(false);
  const [showDepartSheet, setShowDepartSheet] = useState(false);
  /** Destination whose home-card clock chip opened the time sheet. */
  const [homeTimePlace, setHomeTimePlace] = useState<Place | null>(null);
  // The chosen order is remembered between visits (it used to reset to Fastest).
  const [sortMode, setSortModeState] = useState<SortMode>(() => {
    try {
      const saved = localStorage.getItem("bmi.sortMode.v1");
      if (saved === "best" || saved === "fastest" || saved === "fewest-transfers" || saved === "least-walking") return saved;
    } catch {
      /* private mode */
    }
    return "fastest";
  });
  const setSortMode = useCallback((mode: SortMode) => {
    setSortModeState(mode);
    try {
      localStorage.setItem("bmi.sortMode.v1", mode);
    } catch {
      /* private mode */
    }
  }, []);
  const [transportPrefs, setTransportPrefs] = useState<TransportPrefs | undefined>(
    () => loadSettings().transportPrefs,
  );
  // Best-time card stays dismissed for the rest of the session.
  const [bestTimeDismissed, setBestTimeDismissed] = useState(false);
  // Directions detail (Moovit trip sheet) — separate from the results list.
  const [showJourneyDetail, setShowJourneyDetail] = useState(false);
  const apiRetrying = useApiRetrying();
  // Results open raised to the top (user request); drag down or tap Map for the map.
  const resultsRef = useRef<HTMLDivElement>(null);
  const resultsTopRef = useRef<HTMLDivElement>(null);
  const [resultsSnap, setResultsSnap] = useState<SheetSnap>("full");
  /** Directions detail sheet snap — peek keeps the route path visible above Start. */
  const [detailSnap, setDetailSnap] = useState<SheetSnap>("peek");
  /** Stations sheet snap — peek reveals map markers; half/full shows the nearby list. */
  const [nearbySnap, setNearbySnap] = useState<SheetSnap>("half");
  /** Bumped when opening / selecting a trip so the map re-fits the path before Start. */
  const [journeyFitKey, setJourneyFitKey] = useState(0);
  const [nearbyStops, setNearbyStops] = useState<Stop[]>([]);
  const [selectedLineId, setSelectedLineId] = useState<string | null>(null);
  /**
   * Line opened from a stop (home Nearest station, stop board): the direction
   * that leaves that stop, and the stop whose schedule card opens first.
   */
  const [lineContext, setLineContext] = useState<LineContext | null>(null);
  /** Line screen showing one stop's timetable (phone Back closes it first). */
  const [lineTimetableStop, setLineTimetableStop] = useState<Stop | null>(null);
  /** Match tokens for the line currently open in Line Detail (shown even before favourite). */
  const [focusedLineKeys, setFocusedLineKeys] = useState<string[]>([]);
  /**
   * Bumped whenever line focus is cleared or replaced. In-flight `openLine`
   * responses must match this generation or they re-inject a closed line's
   * buses into Live location (e.g. briefly opened 82 keeps tracking forever).
   */
  const lineFocusGenRef = useRef(0);
  const [lineGeometry, setLineGeometry] = useState<[number, number][] | null>(null);
  const [favTick, setFavTick] = useState(0);
  const [liveBuses, setLiveBuses] = useState(() => loadSettings().showLiveBuses);
  /** Setting: live location shows only buses still on their way to the rider's stop. */
  const [liveApproachingOnly, setLiveApproachingOnly] = useState(() => loadSettings().liveApproachingOnly);
  /** Setting: favourite lines' buses also show next to the route / line in focus. */
  const [liveShowFavorites, setLiveShowFavorites] = useState(() => loadSettings().liveShowFavorites);
  // Whether the advanced PlanForm overlay is open (instead of HomeScreen)
  const [showPlanForm, setShowPlanForm] = useState(false);
  // Active-trip: which leg the user has focused on the map via the leg pager dots.
  const [tripFocusLegIndex, setTripFocusLegIndex] = useState<number | null>(null);
  // Active-trip: whether the user has manually panned away from their location.
  const [mapUserPanned, setMapUserPanned] = useState(false);
  // Pending "start trip" confirmation when a trip is already active.
  const [showTripConfirm, setShowTripConfirm] = useState(false);
  /** Line-detail ride waiting on ConfirmReplaceTrip (null = normal plan start). */
  const [pendingLineRide, setPendingLineRide] = useState<Journey | null>(null);
  // Moovit: Back minimizes Live Directions into a floating PiP (trip stays alive).
  const [tripMinimized, setTripMinimized] = useState(() => restoredMinimized === true);
  const tripLive = tripActive && !tripMinimized;
  // Compact once the from/to card and time row have scrolled out of view. Active
  // only while the results sheet is on screen, so leaving the tab (which unmounts
  // the sheet) and coming back starts fresh against the new sheet.
  const resultsCompact = useCompactOnScroll(
    resultsRef,
    state.panel === "journeys" && activeTab === "directions" && !tripLive,
    () => (resultsTopRef.current?.offsetHeight ?? 160) - 8,
  );

  /** UI to restore when leaving Live Directions (Back minimize / Stop). */
  const liveReturnRef = useRef<{
    tab: TabName;
    showJourneyDetail: boolean;
    selectedLineId: string | null;
  } | null>(null);

  const captureLiveReturn = useCallback(() => {
    liveReturnRef.current = {
      tab: activeTab,
      showJourneyDetail,
      selectedLineId,
    };
  }, [activeTab, showJourneyDetail, selectedLineId]);

  const restoreLiveReturn = useCallback(() => {
    const ret = liveReturnRef.current;
    if (!ret) return false;
    setActiveTab(ret.tab);
    setShowJourneyDetail(ret.showJourneyDetail);
    if (ret.tab === "lines") {
      setSelectedLineId(ret.selectedLineId);
      // Keys come back via LineDetailPanel.onLineLoaded once the line reloads.
      setFocusedLineKeys([]);
      if (!ret.selectedLineId) setLineGeometry(null);
    }
    return true;
  }, []);

  // Saved Home / Work with a placeholder subtitle ("My location") get a real address.
  useEffect(() => {
    fillSavedPlaceAddresses();
  }, []);

  // Apply restored minimize flag once trip hydration finishes.
  useEffect(() => {
    if (restoredMinimized == null) return;
    if (tripActive && restoredMinimized) {
      setTripMinimized(true);
      setShowJourneyDetail(true);
    }
  }, [restoredMinimized, tripActive]);

  const showAlerts = activeTab === "directions" || activeTab === "nearby";
  const { visible: serviceAlerts, dismiss: dismissAlert } = useServiceAlerts(showAlerts);

  const searchBias = state.userLocation ?? state.center;

  // Frequent destination for the home screen card (logic in hook, visuals in FrequentDestinationCard)
  const frequentDest = useFrequentDestination(state.userLocation, favTick);
  // Favourite places list for the home screen section
  const homeFavorites = useMemo(() => loadFavorites().places, [favTick]);

  // The home screen is the idle Directions view before any trip is planned.
  // Minimized trips keep browsing UI (home / results / detail) with a PiP chip.
  const isHomeScreenVisible =
    activeTab === "directions" && state.panel === "plan" && !showPlanForm && !tripLive;
  const nearestStop = useNearestStop(state.userLocation, isHomeScreenVisible);

  // Hide the map on the home screen to show the full hero band.
  const showMap =
    !isHomeScreenVisible &&
    (activeTab === "directions" || activeTab === "nearby" || !!selectedLineId);

  const favoriteLineKeys = useMemo(
    () => lineKeysFromFavoriteLines(loadFavorites().lines),
    [favTick],
  );

  const vehicleBbox = useMemo((): [number, number, number, number] | null => {
    const c = state.userLocation ?? state.center;
    const d = 0.25;
    return [c.lat - d, c.lon - d, c.lat + d, c.lon + d];
  }, [state.userLocation?.lat, state.userLocation?.lon, state.center.lat, state.center.lon]);
  const headingDeg = useCompassHeading(showMap);

  const loadNearby = useCallback(async (center: LatLon) => {
    try {
      const r = await api.nearby(center.lat, center.lon, 900);
      setNearbyStops(r.stops);
    } catch {
      setNearbyStops([]);
    }
  }, []);

  // Map taps must not overwrite From/To — destination is only set via search,
  // favorites, or home shortcuts. Accidental map clicks were wiping the To field.
  const onMapClick = useCallback((_point: LatLon) => {}, []);

  const rankedJourneys = useMemo(
    () => rankJourneys(state.plan.journeys, sortMode, transportPrefs),
    [state.plan.journeys, sortMode, transportPrefs],
  );
  // Moovit: merge options that share structure and only differ on first/last line.
  const journeys = useMemo(() => clampJourneys(rankedJourneys), [rankedJourneys]);
  const primaryJourneys = useMemo(() => journeys.map((c) => c.journey), [journeys]);
  const tripInsights = useMemo(() => computeTripInsights(primaryJourneys), [primaryJourneys]);
  const prefsBadgeCount = (sortMode !== "fastest" ? 1 : 0) + countDisabledTransport(transportPrefs);
  /**
   * The exact trip Earlier / Later landed on. A results card bundles several
   * departures of the same route and shows only one, so the card alone can't
   * say which departure Directions is showing. Cleared on a new search or a card tap.
   */
  const [shiftedJourney, setShiftedJourney] = useState<Journey | null>(null);
  const activeJourney: Journey | null =
    shiftedJourney ?? journeys[state.selectedJourney]?.journey ?? journeys[0]?.journey ?? null;
  /**
   * Moovit "Switch": the rider picked another bundled line (506 instead of 500) in the
   * details. The picked itinerary is shown through shiftedJourney; `slots` are the rides
   * whose line was picked, so live buses and the started trip follow only that line.
   * Stale (ignored) as soon as another trip is shown.
   */
  const [linePick, setLinePick] = useState<{ journey: Journey; slots: number[] } | null>(null);
  const activeCard = journeys[state.selectedJourney] ?? journeys[0];
  const cardMembers = useMemo(
    () =>
      (activeCard?.sourceIndices ?? [])
        .map((i) => rankedJourneys[i])
        .filter((j): j is Journey => j != null),
    [activeCard, rankedJourneys],
  );
  const activeAlternatives = useMemo(
    () =>
      activeJourney && linePick?.journey === activeJourney
        ? narrowAlternatives(activeCard?.transitAlternatives, activeJourney, linePick.slots)
        : activeCard?.transitAlternatives,
    [activeCard, activeJourney, linePick],
  );
  const lineOptions = useMemo(() => {
    const alts = activeCard?.transitAlternatives;
    if (!activeJourney || !alts) return undefined;
    return alts.map((a, slot) => lineOptionsForSlot(activeJourney, cardMembers, a, slot));
  }, [activeCard, activeJourney, cardMembers]);
  const pickLine = useCallback(
    (slot: number, journey: Journey) => {
      setShiftedJourney(journey);
      setLinePick((prev) => ({
        journey,
        slots: [...new Set([...(prev && prev.journey === activeJourney ? prev.slots : []), slot])],
      }));
    },
    [activeJourney],
  );
  // Live navigation draws the trip being navigated, not whatever the results list
  // holds: after the app is reopened (session restored) there are no results, and
  // the map showed only the stop dots with no route line.
  const mapJourney = tripLive && activeTrip
    ? activeTrip.journey
    : activeTab === "directions"
      ? activeJourney
      : null;
  // On a route the drawn line already shows where to board; generic "stops around you" dots only confuse.
  const NO_STOPS = useMemo<Stop[]>(() => [], []);
  /** A live bus the user tapped: its whole route is drawn until dismissed. */
  const [vehicleFocus, setVehicleFocus] = useState<{ data: VehicleRouteResponse; vehicleId: string } | null>(null);
  const [vehicleFocusError, setVehicleFocusError] = useState(false);
  const mapStops = mapJourney || vehicleFocus ? NO_STOPS : nearbyStops;

  // Live buses on the map: favourites + next boardable trip/result leg + open line.
  // Never dump every leg of a leftover plan — that painted random transfer buses
  // (e.g. 82) long after the user left the results sheet.
  const journeyLineKeys = useMemo(() => {
    const keys: string[] = [];
    if (activeTrip?.journey) {
      keys.push(
        ...lineKeysForNextLiveLeg(
          activeTrip.journey,
          activeTrip.legIndex ?? 0,
          activeTrip.transitAlternatives,
        ),
      );
      // A later step the rider swiped to: its line's buses too.
      if (tripFocusLegIndex != null && activeTrip.journey.legs[tripFocusLegIndex]?.mode === "transit") {
        keys.push(
          ...lineKeysForNextLiveLeg(activeTrip.journey, tripFocusLegIndex, activeTrip.transitAlternatives),
        );
      }
    }
    // Planned itinerary only while results/detail are open — not on stop/home leftovers.
    if (activeTab === "directions" && state.panel === "journeys" && !tripActive && activeJourney) {
      keys.push(...lineKeysForNextLiveLeg(activeJourney, 0, activeAlternatives));
    }
    return keys;
  }, [
    activeTab,
    state.panel,
    state.selectedJourney,
    activeJourney,
    activeTrip?.journey,
    activeTrip?.legIndex,
    activeTrip?.transitAlternatives,
    tripActive,
    activeAlternatives,
    tripFocusLegIndex,
  ]);
  const preferredLineKeys = useMemo(() => {
    // focusedLineKeys only apply while Line Detail is open — never after close.
    const focused = selectedLineId ? focusedLineKeys : [];
    const relevant = [...journeyLineKeys, ...focused];
    // Setting off: favourites only on the plain map. A route, live trip or open line
    // hides them even when it has no live-tracked line (e.g. a light-rail-only route).
    const routeOnScreen =
      tripActive || !!selectedLineId || (activeTab === "directions" && state.panel === "journeys" && !!activeJourney);
    const favs = liveShowFavorites || !routeOnScreen ? favoriteLineKeys : [];
    const keys = [...favs, ...relevant];
    return [...new Set(keys.map((k) => k.trim()).filter(Boolean))];
  }, [
    favoriteLineKeys,
    journeyLineKeys,
    focusedLineKeys,
    selectedLineId,
    liveShowFavorites,
    tripActive,
    activeTab,
    state.panel,
    activeJourney,
  ]);

  // Prefetch whenever we have lines to track — markers appear as soon as any map shows.
  const showVehicles = liveBuses && preferredLineKeys.length > 0;
  const {
    vehicles: rawVehicles,
    loading: vehiclesLoading,
    error: vehiclesError,
  } = useVehicles(showVehicles, vehicleBbox, null, preferredLineKeys);
  const liveLineLabels = useMemo(
    () => [...new Set(preferredLineKeys.map(liveKeyLabel))],
    [preferredLineKeys],
  );
  /** Bumped by Live location presses: MapCanvas flies to the buses and blinks them. */
  /** Line detail sheet lowered while showing live buses on the map. */
  const [lineSheetPeek, setLineSheetPeek] = useState(false);
  /** One-line answer after a Live location press (replaces the old floating bar). */
  const [liveToast, setLiveToast] = useState<LiveToastState | null>(null);
  const [liveFocus, setLiveFocus] = useState<LiveFocusRequest | null>(null);

  const shownVehicles = useMemo(
    () =>
      prioritizeVehicles(rawVehicles, {
        near: state.userLocation ?? state.center,
        preferredKeys: preferredLineKeys,
        preferredOnly: true,
        limit: 100,
      }),
    [
      rawVehicles,
      preferredLineKeys,
      state.userLocation?.lat,
      state.userLocation?.lon,
      state.center.lat,
      state.center.lon,
    ],
  );
  // Put the buses physically on the drawn line (and drop other variants of a journey line).
  const legShapes = useLegShapes(mapJourney);
  const approachLines = useMemo(
    () => legShapes.map((s) => s.approach).filter((c) => c.length >= 2),
    [legShapes],
  );
  const tripLegIndex = activeTrip?.legIndex ?? -1;
  /** Live trip, favourites off: line keys of the wait/ride step on screen (others fade). */
  const tripStepKeys = useMemo(() => {
    if (!tripLive || liveShowFavorites || !activeTrip?.journey) return null;
    const step = tripFocusLegIndex ?? activeTrip.legIndex ?? 0;
    if (activeTrip.journey.legs[step]?.mode !== "transit") return null;
    const keys = lineKeysForNextLiveLeg(activeTrip.journey, step, activeTrip.transitAlternatives);
    return keys.length ? keys : null;
  }, [tripLive, liveShowFavorites, activeTrip?.journey, activeTrip?.legIndex, activeTrip?.transitAlternatives, tripFocusLegIndex]);
  const tripPhase = activeTrip?.phase;
  const tripJourney = activeTrip?.journey;
  const tripAlternatives = activeTrip?.transitAlternatives;
  const lineBoardStop = lineContext?.stop;
  const vehicles = useMemo(() => {
    const tracks: VehicleTrack[] = legShapes.map((s) => {
      const leg = mapJourney?.legs[s.legIndex];
      // Boarding stop of a leg not ridden yet; once on the bus, its own bus is past it.
      const boarded =
        tripActive &&
        (s.legIndex < tripLegIndex ||
          (s.legIndex === tripLegIndex && (tripPhase === "onboard" || tripPhase === "alight")));
      return s.track.exclusive && leg && !boarded ? { ...s.track, boardAt: leg.from } : s.track;
    });
    if (lineGeometry && lineGeometry.length >= 2 && focusedLineKeys.length) {
      tracks.push({
        keys: focusedLineKeys,
        coords: lineGeometry,
        boardAt: lineBoardStop ? { lat: lineBoardStop.lat, lon: lineBoardStop.lon } : undefined,
      });
    }
    let snapped = snapVehiclesToTracks(shownVehicles, tracks, [...favoriteLineKeys, ...focusedLineKeys], {
      approachingOnly: liveApproachingOnly,
    });
    // Riding: the rider's own dot is the bus; its lagging marker would sit behind them.
    if (tripActive && tripJourney && (tripPhase === "onboard" || tripPhase === "alight")) {
      const riddenKeys = toPreferredKeySet(
        lineKeysForNextLiveLeg(tripJourney, tripLegIndex, tripAlternatives),
      );
      if (riddenKeys.size > 0) {
        snapped = hideRiddenVehicle(snapped, state.userLocation ?? null, (v) =>
          vehicleMatchesPreferred(v, riddenKeys),
        );
      }
    }
    if (!tripStepKeys) return snapped;
    // Wait / ride step on screen: only that line stands out, the rest fade.
    const stepSet = toPreferredKeySet(tripStepKeys);
    return snapped.map((v) => (vehicleMatchesPreferred(v, stepSet) ? v : { ...v, faded: true }));
  }, [
    tripStepKeys,
    shownVehicles,
    legShapes,
    lineGeometry,
    focusedLineKeys,
    favoriteLineKeys,
    mapJourney,
    tripActive,
    tripLegIndex,
    tripPhase,
    lineBoardStop,
    liveApproachingOnly,
    tripJourney,
    tripAlternatives,
    state.userLocation,
  ]);
  const vehiclesCountRef = useRef(0);
  vehiclesCountRef.current = vehicles.length;
  const vehiclesRef = useRef(vehicles);
  vehiclesRef.current = vehicles;
  // A planned route / live trip already shows its own line; the bus tap is for the free map.
  const vehicleTapEnabled = !mapJourney && !tripLive;
  const focusVehicle = useCallback((v: VehiclePosition) => {
    api
      .vehicleRoute(v)
      .then((data) => {
        setVehicleFocusError(false);
        setVehicleFocus({ data, vehicleId: v.vehicleId });
        // Lower the Stations sheet so the whole route has room on the map.
        setNearbySnap((cur) => (cur === "peek" ? cur : "peek"));
      })
      .catch(() => {
        setVehicleFocus(null);
        setVehicleFocusError(true);
      });
  }, []);
  useEffect(() => {
    if (!vehicleFocusError) return;
    const id = window.setTimeout(() => setVehicleFocusError(false), 3500);
    return () => window.clearTimeout(id);
  }, [vehicleFocusError]);
  // Leaving the free map (route, trip, another tab) drops the focused bus.
  useEffect(() => {
    if (!vehicleTapEnabled) setVehicleFocus(null);
  }, [vehicleTapEnabled, activeTab]);
  // Keep the grey "already driven" part moving with the bus.
  const focusedVehicleId = vehicleFocus?.vehicleId ?? null;
  useEffect(() => {
    if (!focusedVehicleId) return;
    const id = window.setInterval(() => {
      const v = vehiclesRef.current.find((x) => x.vehicleId === focusedVehicleId);
      if (!v) return;
      api
        .vehicleRoute(v)
        .then((data) =>
          setVehicleFocus((cur) => (cur?.vehicleId === focusedVehicleId ? { data, vehicleId: focusedVehicleId } : cur)),
        )
        .catch(() => {});
    }, 30_000);
    return () => window.clearInterval(id);
  }, [focusedVehicleId]);
  /** Buses shown on the Live location button (only when tracking is on). */
  const liveBusCount = liveBuses ? vehicles.length : 0;

  const journeyGhosts = useMemo(() => {
    if (activeTab !== "directions" || state.panel !== "journeys" || primaryJourneys.length < 2) {
      return [];
    }
    return ghostJourneyRoutes(primaryJourneys, state.selectedJourney);
  }, [activeTab, primaryJourneys, state.panel, state.selectedJourney]);
  const journeyGhostLines = useMemo(() => journeyGhosts.map((g) => g.coords), [journeyGhosts]);
  const journeyGhostIndices = useMemo(() => journeyGhosts.map((g) => g.index), [journeyGhosts]);

  // Re-fit the route into whatever map is visible after the results sheet moves.
  useEffect(() => {
    if (state.panel !== "journeys") return;
    const id = window.setTimeout(() => setJourneyFitKey((k) => k + 1), 380);
    return () => window.clearTimeout(id);
    // activeJourney: the first result lands after the sheet has settled.
  }, [resultsSnap, state.panel, activeJourney]);

  /** Card briefly highlighted after tapping its grey route on the map. */
  const [flashJourney, setFlashJourney] = useState<number | null>(null);
  const focusJourneyFromMap = useCallback(
    (index: number) => {
      state.setSelectedJourney(index);
      setResultsSnap("full");
      setFlashJourney(index);
      // After the sheet rises, bring that card into view.
      window.setTimeout(() => {
        document
          .querySelector(`[data-journey-index="${index}"]`)
          ?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 320);
      window.setTimeout(() => setFlashJourney((cur) => (cur === index ? null : cur)), 1600);
    },
    [state],
  );

  // Keep selection in range after clamping merges cards.
  useEffect(() => {
    if (journeys.length === 0) return;
    if (state.selectedJourney >= journeys.length) state.setSelectedJourney(0);
  }, [journeys.length, state.selectedJourney, state.setSelectedJourney]);

  // Keep results list-first (Moovit); collapse detail when leaving journeys.
  useEffect(() => {
    if (state.panel !== "journeys") {
      setShowJourneyDetail(false);
      setResultsSnap("full");
    }
  }, [state.panel]);

  /**
   * Start a route search and always land on the results list.
   * Never auto-enter a journey (including when there is only one option).
   * Earlier/Later on DirectionsSheet still calls planTrip directly so detail stays open.
   */
  const searchRoutes = useCallback(
    (...args: Parameters<AppState["planTrip"]>) => {
      setShowJourneyDetail(false);
      return state.planTrip(...args);
    },
    [state],
  );

  // Reset PlanForm when navigating away from the plan panel.
  useEffect(() => {
    if (state.panel !== "plan") setShowPlanForm(false);
  }, [state.panel]);

  // Re-read favourite lines when any tab toggles a favourite (live buses filter).
  // Favouriting a line turns Live Location on so buses appear right away on the map.
  useEffect(() => {
    const onFavoritesChanged = () => {
      setFavTick((x) => x + 1);
      // Not when the rider turned live buses off in Settings: that choice stays.
      if (loadFavorites().lines.length > 0 && loadSettings().showLiveBuses) setLiveBuses(true);
    };
    window.addEventListener(FAVORITES_CHANGED_EVENT, onFavoritesChanged);
    return () => window.removeEventListener(FAVORITES_CHANGED_EVENT, onFavoritesChanged);
  }, []);

  // Older favourites only stored the line number — patch in GTFS ids so Live
  // location shows that corridor, not every other "19" in the country.
  useEffect(() => {
    let cancelled = false;
    void ensureFavoriteLineGtfsIds(async (index) => {
      const detail = await api.lineDetail(String(index));
      return detail.line;
    }).then((changed) => {
      if (!cancelled && changed) setFavTick((x) => x + 1);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // More tab writes settings to localStorage — keep live-buses / walk in sync.
  useEffect(() => {
    const onSettingsChanged = () => {
      const s = loadSettings();
      setLiveBuses(s.showLiveBuses);
      setLiveApproachingOnly(s.liveApproachingOnly);
      setLiveShowFavorites(s.liveShowFavorites);
    };
    window.addEventListener(SETTINGS_CHANGED_EVENT, onSettingsChanged);
    return () => window.removeEventListener(SETTINGS_CHANGED_EVENT, onSettingsChanged);
  }, []);

  const fromIsCurrentLocation = useMemo(() => {
    if (!state.from || !state.userLocation) return false;
    const dLat = Math.abs(state.from.lat - state.userLocation.lat);
    const dLon = Math.abs(state.from.lon - state.userLocation.lon);
    return dLat < 0.0008 && dLon < 0.0008;
  }, [state.from, state.userLocation]);

  const openSearch = useCallback((target: SearchTarget = "to") => {
    setSearchTarget(target);
    setShowSearch(true);
  }, []);

  const closeLine = useCallback(() => {
    lineFocusGenRef.current += 1;
    setLineContext(null);
    setLineTimetableStop(null);
    setSelectedLineId(null);
    setFocusedLineKeys([]);
    setLineGeometry(null);
    setLineSheetPeek(false);
  }, []);

  // ── Screen history (stop ⇄ line ⇄ journey detail) ─────────────────────────
  /**
   * Each time a stop or line opens from another screen, the screen it covered is
   * saved here. Back (in-app ← or the phone's Back) restores exactly that screen,
   * so Stations → stop → line → Back lands on the stop in Stations, not on the
   * Lines tab.
   */
  type ScreenSnapshot = {
    tab: TabName;
    lineId: string | null;
    lineContext: LineContext | null;
    stop: Stop | null;
    journeyDetail: boolean;
    tabHistory: TabName[];
  };
  const screenStackRef = useRef<ScreenSnapshot[]>([]);
  const currentScreenRef = useRef<Omit<ScreenSnapshot, "tabHistory">>({
    tab: activeTab,
    lineId: null,
    lineContext: null,
    stop: null,
    journeyDetail: false,
  });
  currentScreenRef.current = {
    tab: activeTab,
    lineId: selectedLineId,
    lineContext,
    stop: state.panel === "stop" ? state.selectedStop : null,
    journeyDetail: showJourneyDetail,
  };
  const pushScreen = useCallback(() => {
    screenStackRef.current = [
      ...screenStackRef.current,
      { ...currentScreenRef.current, tabHistory: [...tabHistoryRef.current] },
    ].slice(-20);
  }, []);

  /** Show a line in the Lines tab without touching the screen history. */
  const showLine = useCallback(async (line: Line | string, ctx?: LineContext | null) => {
    const id = typeof line === "string" ? line : line.id;
    setLineContext(ctx ?? null);
    setLineTimetableStop(null);
    // Never match by route index / bare name: R1 is GTFS "1" and would pull in bus 1.
    const gen = ++lineFocusGenRef.current;
    setSelectedLineId(id);
    setFocusedLineKeys(typeof line === "string" ? [] : liveKeysForRoute(line));
    setLineSheetPeek(false);
    setActiveTab("lines");
    setShowSearch(false);
    // Live buses are on while inspecting a line on the map (for now only: the saved
    // setting is the rider's, and opening a line used to switch it back on for good).
    setLiveBuses(true);
    try {
      const detail = await api.lineDetail(
        id,
        ctx?.direction !== undefined ? { direction: ctx.direction } : undefined,
      );
      // Sheet closed / another line opened while we waited — do not revive tracking.
      if (gen !== lineFocusGenRef.current) return;
      setLineGeometry(detail.geometry ?? null);
      if (detail.line) setFocusedLineKeys(liveKeysForRoute(detail.line));
    } catch {
      if (gen !== lineFocusGenRef.current) return;
      setLineGeometry(null);
    }
  }, []);

  /** Back from a stop / line: return to the screen it was opened from. */
  const screenBack = useCallback(
    (fallback: () => void) => {
      const snap = screenStackRef.current.pop();
      if (!snap) {
        fallback();
        return;
      }
      if (snap.tab !== currentScreenRef.current.tab) {
        poppingTabRef.current = true;
        setActiveTab(snap.tab);
      }
      tabHistoryRef.current = snap.tabHistory;
      if (snap.lineId) void showLine(snap.lineId, snap.lineContext);
      else closeLine();
      if (snap.stop) state.openStop(snap.stop);
      else if (state.panel === "stop") state.clearStop();
      if (snap.journeyDetail) setShowJourneyDetail(true);
    },
    [showLine, closeLine, state],
  );

  // Back at a top-level screen: older saved screens no longer apply.
  useEffect(() => {
    if (!selectedLineId && state.panel !== "stop") screenStackRef.current = [];
  }, [selectedLineId, state.panel]);

  const closeStopScreen = useCallback(() => screenBack(state.clearStop), [screenBack, state.clearStop]);
  const closeLineScreen = useCallback(() => screenBack(closeLine), [screenBack, closeLine]);

  /** ← returns to the previous screen in the trip flow. */
  const goBack = useCallback(() => {
    if (showDepartSheet) {
      setShowDepartSheet(false);
      return;
    }
    if (showPreferences) {
      setShowPreferences(false);
      return;
    }
    if (showSearch) {
      setShowSearch(false);
      return;
    }
    if (tripLive) {
      // Moovit: back keeps the trip running as a floating chip and returns
      // to the screen the user was on before Live Directions took over.
      setTripMinimized(true);
      setMinimized(true);
      if (!restoreLiveReturn()) setShowJourneyDetail(true);
      setTripFocusLegIndex(null);
      setMapUserPanned(false);
      return;
    }
    if (showJourneyDetail) {
      setShowJourneyDetail(false);
      return;
    }
    if (state.panel === "stop") {
      closeStopScreen();
      return;
    }
    if (state.panel === "journeys") {
      state.resetPlan();
      setShowPlanForm(false);
      return;
    }
    if (showPlanForm) {
      setShowPlanForm(false);
      return;
    }
  }, [
    showDepartSheet,
    showPreferences,
    showSearch,
    tripLive,
    showJourneyDetail,
    state,
    showPlanForm,
    setMinimized,
    restoreLiveReturn,
    closeStopScreen,
  ]);

  // ── System Back (Android button / gesture) ────────────────────────────────
  /** Tabs visited before the current one, so Back returns to the previous page. */
  const tabHistoryRef = useRef<TabName[]>([]);
  const prevTabRef = useRef<TabName>(activeTab);
  const poppingTabRef = useRef(false);
  useEffect(() => {
    const prev = prevTabRef.current;
    prevTabRef.current = activeTab;
    if (prev === activeTab) return;
    if (poppingTabRef.current) {
      poppingTabRef.current = false;
      return;
    }
    const stack = tabHistoryRef.current.filter((tab) => tab !== activeTab && tab !== prev);
    stack.push(prev);
    tabHistoryRef.current = stack.slice(-8);
  }, [activeTab]);

  const inFlowBack =
    showDepartSheet ||
    showPreferences ||
    showSearch ||
    tripLive ||
    showJourneyDetail ||
    state.panel === "stop" ||
    state.panel === "journeys" ||
    showPlanForm;
  const canGoBack =
    homeTimePlace != null ||
    mapPickSlot != null ||
    showTripConfirm ||
    inFlowBack ||
    selectedLineId != null ||
    activeTab !== "directions";

  const systemBack = useCallback(() => {
    if (homeTimePlace) {
      setHomeTimePlace(null);
      return;
    }
    if (mapPickSlot) {
      setMapPickSlot(null);
      return;
    }
    if (showTripConfirm) {
      setShowTripConfirm(false);
      setPendingLineRide(null);
      return;
    }
    if (lineTimetableStop && selectedLineId && activeTab === "lines" && !inFlowBack) {
      setLineTimetableStop(null);
      return;
    }
    if (inFlowBack) {
      goBack();
      return;
    }
    if (selectedLineId) {
      closeLineScreen();
      return;
    }
    if (activeTab !== "directions") {
      const prev = tabHistoryRef.current.pop() ?? "directions";
      poppingTabRef.current = true;
      setActiveTab(prev);
      if (prev !== "nearby") state.clearStop();
      if (prev === "directions") setShowPlanForm(false);
    }
  }, [homeTimePlace, mapPickSlot, showTripConfirm, lineTimetableStop, inFlowBack, goBack, selectedLineId, closeLineScreen, activeTab, state]);

  useBackTrap(canGoBack, systemBack);

  /** Core start logic, shared by handleStartTrip and handleConfirmReplaceTrip. */
  const doStartTrip = useCallback(() => {
    if (!activeJourney) return;
    // A line picked in the details narrows that ride to it; the rest keep their options.
    const alts = activeAlternatives;
    // Member itineraries let Switch / soonest-arrival assumption swap the stop rail.
    const members = cardMembers;
    captureLiveReturn();
    startTrip(activeJourney, alts, members.length > 0 ? members : undefined);
    setTripMinimized(false);
    setMinimized(false);
    setShowJourneyDetail(false);
    setTripFocusLegIndex(null);
    setMapUserPanned(false);
  }, [
    activeJourney,
    startTrip,
    activeAlternatives,
    cardMembers,
    setMinimized,
    captureLiveReturn,
  ]);

  /**
   * Called when user taps "Start trip". If a trip is already running we surface
   * a confirm dialog (Moovit: existing-trip warning) instead of silently replacing.
   */
  const handleStartTrip = useCallback(() => {
    if (!activeJourney) return;
    if (tripActive) {
      setShowTripConfirm(true);
      return;
    }
    doStartTrip();
  }, [activeJourney, tripActive, doStartTrip]);

  /** User confirmed they want to replace the active trip. */
  const handleConfirmReplaceTrip = useCallback(() => {
    setShowTripConfirm(false);
    if (pendingLineRide) {
      captureLiveReturn();
      startTrip(pendingLineRide);
      setPendingLineRide(null);
      closeLine();
      setActiveTab("directions");
      setTripMinimized(false);
      setShowJourneyDetail(false);
      setTripFocusLegIndex(null);
      setMapUserPanned(false);
      return;
    }
    doStartTrip();
  }, [captureLiveReturn, closeLine, doStartTrip, pendingLineRide, startTrip]);

  /** Expand the minimized PiP back into full Live Directions. */
  const handleExpandTrip = useCallback(() => {
    captureLiveReturn();
    setTripMinimized(false);
    setMinimized(false);
    setShowJourneyDetail(false);
    setActiveTab("directions");
    setTripFocusLegIndex(null);
    setMapUserPanned(false);
  }, [captureLiveReturn, setMinimized]);

  const handleEndTrip = useCallback(() => {
    endTrip();
    setTripMinimized(false);
    if (!restoreLiveReturn()) setShowJourneyDetail(false);
    liveReturnRef.current = null;
    setTripFocusLegIndex(null);
    setMapUserPanned(false);
  }, [endTrip, restoreLiveReturn]);

  /** PiP X — dismiss floating window and end navigation; stay on the current tab. */
  const handleClosePip = useCallback(() => {
    endTrip();
    liveReturnRef.current = null;
    setTripMinimized(false);
    setTripFocusLegIndex(null);
    setMapUserPanned(false);
  }, [endTrip]);

  /**
   * Earlier / Later: page to the trip before / after the one shown (or, with no
   * trips listed, before / after the searched time), keeping Directions open.
   * See lib/shiftPlan.ts for why Earlier searches back and then picks.
   */
  const shiftBaseAbs = useCallback((): number => {
    const today = israelClock();
    if (activeJourney) {
      return journeyDepartAbs(activeJourney, state.when === "leave" ? state.planDate : today.isoDate);
    }
    if (state.when === "leave" && state.departTime) {
      const [h, m] = state.departTime.split(":").map(Number);
      return absSeconds(state.planDate, h * 3600 + m * 60);
    }
    return absSeconds(today.isoDate, today.seconds);
  }, [activeJourney, state.when, state.planDate, state.departTime]);

  /**
   * The neighbouring trips are looked up ahead of time (once Directions has been
   * open a moment), so a press usually shows the next trip at once. A press that
   * beats the lookup waits on the same request while the strip shows it is busy.
   */
  const neighbourRef = useRef<{ key: string; promise: Promise<ShiftFound>; ctrl: AbortController }[]>([]);
  const adoptedJourneysRef = useRef<Journey[] | null>(null);
  const shiftGenRef = useRef(0);
  const [shiftBusy, setShiftBusy] = useState<ShiftDir | null>(null);

  const findNeighbour = useCallback(
    (dir: ShiftDir, baseAbs: number): Promise<ShiftFound> | null => {
      const o = state.from;
      const d = state.to;
      if (!o || !d) return null;
      const maxWalk = loadSettings().maxWalkM;
      const key = [dir, baseAbs, o.lat, o.lon, d.lat, d.lon, maxWalk, sortMode, JSON.stringify(transportPrefs ?? null)].join("|");
      const hit = neighbourRef.current.find((n) => n.key === key);
      if (hit) return hit.promise;
      const ctrl = new AbortController();
      const promise = findShifted({
        from: o,
        to: d,
        baseAbs,
        dir,
        plan: (at, signal) => api.plan(o, d, { ...at, maxWalk }, signal),
        prepare: (res) => preparePlanJourneys(res, o, d),
        rank: (list) => rankJourneys(list, sortMode, transportPrefs),
        signal: ctrl.signal,
      });
      const entry = { key, promise, ctrl };
      // A failed lookup must not stick: the next press asks again.
      promise.catch(() => {
        neighbourRef.current = neighbourRef.current.filter((n) => n !== entry);
      });
      const kept = neighbourRef.current.slice(-5);
      neighbourRef.current.slice(0, -5).forEach((n) => n.ctrl.abort());
      neighbourRef.current = [...kept, entry];
      return promise;
    },
    [state.from, state.to, sortMode, transportPrefs],
  );

  // New start / destination: old lookups are for another trip.
  useEffect(() => {
    neighbourRef.current.forEach((n) => n.ctrl.abort());
    neighbourRef.current = [];
  }, [state.from, state.to]);

  // Look up the trips before and after the one shown, a moment after it opens.
  const directionsOpen = showJourneyDetail && state.panel === "journeys" && !!activeJourney;
  useEffect(() => {
    if (!directionsOpen || !activeJourney || state.plan.loading) return;
    if (!activeJourney.legs.some((l) => l.mode === "transit")) return;
    const baseAbs = shiftBaseAbs();
    const timer = window.setTimeout(() => {
      findNeighbour(1, baseAbs)?.catch(() => undefined);
      findNeighbour(-1, baseAbs)?.catch(() => undefined);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [directionsOpen, activeJourney, state.plan.loading, shiftBaseAbs, findNeighbour]);

  const shiftPlan = useCallback(
    async (dir: ShiftDir) => {
      const gen = ++shiftGenRef.current;
      const promise = findNeighbour(dir, shiftBaseAbs());
      if (!promise) return;
      setShiftBusy(dir);
      try {
        const found = await promise;
        if (gen !== shiftGenRef.current) return;
        adoptedJourneysRef.current = found.journeys;
        state.adoptPlan(found.journeys, {
          leaveAt: found.leaveAt,
          leaveDate: found.leaveDate,
          reason: found.journeys.length ? undefined : found.reason ?? "no_service_soon",
        });
        setShiftedJourney(found.pick);
        // Nothing before / after within reach: the results (with the strip) take over.
        if (!found.pick) setShowJourneyDetail(false);
      } catch {
        /* offline / server error: the strip stops spinning, pressing again retries */
      } finally {
        if (gen === shiftGenRef.current) setShiftBusy(null);
      }
    },
    [findNeighbour, shiftBaseAbs, state],
  );

  // Any other new plan (search, swap, re-plan) drops the Earlier / Later trip.
  useEffect(() => {
    if (state.plan.journeys !== adoptedJourneysRef.current) setShiftedJourney(null);
  }, [state.plan.journeys]);

  // Highlight the results card that holds the shown trip.
  useEffect(() => {
    if (!shiftedJourney) return;
    const i = rankedJourneys.indexOf(shiftedJourney);
    const card = journeys.findIndex((c) => c.sourceIndices.includes(i));
    if (card >= 0 && card !== state.selectedJourney) state.setSelectedJourney(card);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shiftedJourney, rankedJourneys, journeys]);

  const shareTrip = useCallback(async () => {
    if (!activeJourney || !state.from || !state.to) return;
    const text = `${displayPlaceLabel(state.from.label)} → ${displayPlaceLabel(state.to.label)}\n${formatClock12h(activeJourney.departSeconds)} – ${formatClock12h(activeJourney.arrivalSeconds)}`;
    try {
      if (navigator.share) await navigator.share({ text });
      else await navigator.clipboard.writeText(text);
    } catch {
      /* user cancelled */
    }
  }, [activeJourney, state.from, state.to]);

  const departLabel = useMemo(() => {
    // Another day than today is named ("Thursday 08:00"): the pill used to show the
    // hour alone, so a trip planned for later in the week read as today's.
    const withDay = (clock: string) => {
      const [h, m] = clock.split(":").map(Number);
      const day = departureDayLabel((h || 0) * 3600 + (m || 0) * 60, dayOffsetOf({ serviceDate: state.planDate }));
      return day ? `${day} ${clock}` : clock;
    };
    if (state.arriveByTime) return t("Arrive by {time}", { time: withDay(state.arriveByTime) });
    if (state.when === "now") return t("Depart now");
    if (state.departTime) return t("Depart at {time}", { time: withDay(state.departTime) });
    return t("Depart at");
  }, [state.when, state.departTime, state.arriveByTime, state.planDate, locale]);

  /** Searched time (with its day when not today) for the empty-results Earlier/Later strip. */
  const emptyShiftLabel = useMemo(() => {
    if (state.when !== "leave" || !state.departTime) return departLabel;
    const [h, m] = state.departTime.split(":").map(Number);
    const day = departureDayLabel(h * 3600 + m * 60, dayOffsetOf({ serviceDate: state.planDate }));
    return day ? `${day} ${state.departTime}` : state.departTime;
  }, [departLabel, state.when, state.departTime, state.planDate]);

  const handleDepartAction = useCallback(
    (action: DepartAtAction) => {
      if (action.type === "now") {
        void searchRoutes(undefined, undefined, { forceNow: true });
        return;
      }
      if (action.type === "plus15") {
        const base =
          state.when === "leave" && state.departTime
            ? state.departTime
                .split(":")
                .reduce((acc, v, i) => acc + Number(v) * (i === 0 ? 3600 : 60), 0)
            : secondsSinceLocalMidnight();
        const next = (base + 15 * 60) % 86400;
        const hh = String(Math.floor(next / 3600)).padStart(2, "0");
        const mm = String(Math.floor((next % 3600) / 60)).padStart(2, "0");
        void searchRoutes(undefined, undefined, { leaveAt: `${hh}:${mm}` });
        return;
      }
      if (action.type === "latest") {
        void searchRoutes(undefined, undefined, { leaveAt: "21:00" });
        return;
      }
      if (action.type === "departAt") {
        void searchRoutes(undefined, undefined, {
          leaveAt: action.time,
          leaveDate: action.date,
        });
        return;
      }
      if (action.type === "arriveBy") {
        void searchRoutes(undefined, undefined, {
          arriveBy: action.time,
          arriveDate: action.date,
        });
      }
    },
    [searchRoutes, state.when, state.departTime],
  );

  /**
   * Live location pressed: make sure tracking is on, then fly the map to the
   * nearest buses of the tracked lines (relative to `near`) and blink them.
   * Optional `preferredKeys` (journey next-leg) scopes the blink to those lines.
   * Pressing again re-finds them; the LIVE chip's ✕ turns tracking off.
   */
  const requestLiveFocus = useCallback((near: LatLon | null, preferredKeys?: string[]) => {
    // Unlock my-location follow immediately so the zoom isn't eaten by the next GPS easeTo.
    setMapUserPanned(true);
    setLiveBuses(true);
    saveSettings({ showLiveBuses: true });
    const key = Date.now();
    setLiveFocus({
      key,
      near,
      preferredKeys: preferredKeys?.length ? preferredKeys : undefined,
    });
    setLiveToast({ key, count: null });
  }, []);
  const dismissLiveToast = useCallback(() => setLiveToast(null), []);

  const turnOffLiveBuses = useCallback(() => {
    setLiveBuses(false);
    saveSettings({ showLiveBuses: false });
    setLiveFocus(null);
    setLiveToast(null);
  }, []);

  // Live location starts pressed: on for every new trip and every new set of
  // route results. A tap on the pressed button turns it off (see handle*Live).
  const turnOnLiveBuses = useCallback(() => {
    setLiveBuses(true);
    saveSettings({ showLiveBuses: true });
  }, []);
  useEffect(() => {
    if (tripActive) turnOnLiveBuses();
  }, [tripActive, turnOnLiveBuses]);
  useEffect(() => {
    if (rankedJourneys.length > 0) turnOnLiveBuses();
  }, [rankedJourneys, turnOnLiveBuses]);

  /** Boarding stop of the first bus leg at/after `fromLeg` — where the user waits. */
  const liveAnchorForJourney = useCallback(
    (journey: Journey | null | undefined, fromLeg = 0): LatLon | null => {
      if (!journey) return null;
      for (let i = Math.max(0, fromLeg); i < journey.legs.length; i++) {
        const leg = journey.legs[i];
        if (leg.mode === "transit" && isLiveTrackableRoute(leg.route)) {
          return { lat: leg.from.lat, lon: leg.from.lon };
        }
      }
      return state.userLocation ?? null;
    },
    [state.userLocation],
  );

  const handleDirectionsLive = useCallback(() => {
    if (liveBuses) {
      turnOffLiveBuses();
      return;
    }
    requestLiveFocus(
      liveAnchorForJourney(activeJourney),
      lineKeysForNextLiveLeg(activeJourney, 0, activeAlternatives),
    );
  }, [
    liveBuses,
    turnOffLiveBuses,
    requestLiveFocus,
    liveAnchorForJourney,
    activeJourney,
    activeAlternatives,
  ]);

  const handleTripLive = useCallback(() => {
    if (liveBuses) {
      turnOffLiveBuses();
      return;
    }
    const fromLeg = activeTrip?.legIndex ?? 0;
    requestLiveFocus(
      liveAnchorForJourney(activeTrip?.journey, fromLeg),
      lineKeysForNextLiveLeg(
        activeTrip?.journey,
        fromLeg,
        activeTrip?.transitAlternatives,
      ),
    );
  }, [
    liveBuses,
    turnOffLiveBuses,
    requestLiveFocus,
    liveAnchorForJourney,
    activeTrip?.journey,
    activeTrip?.legIndex,
    activeTrip?.transitAlternatives,
  ]);

  /** Recenter + unlock compass (iOS needs a gesture for heading). Re-locks follow in a live trip. */
  const handleLocate = useCallback(async () => {
    if (tripLive) {
      setMapUserPanned(false);
      setTripFocusLegIndex(null);
    }
    await requestCompassPermission();
    await state.locate();
  }, [state, tripLive]);

  /** Called when user pages the LegPager dots during active trip. */
  // The trip moved to a new step (or wait → ride): drop any step the rider was
  // previewing and follow them again, like the step pager does. Otherwise the
  // map stayed on an old preview (e.g. the first walk) during the last walk.
  const tripStepKey = activeTrip ? `${activeTrip.legIndex}|${activeTrip.phase}` : "";
  useEffect(() => {
    if (!tripStepKey) return;
    setTripFocusLegIndex(null);
    setMapUserPanned(false);
  }, [tripStepKey]);

  const handleSelectTripLeg = useCallback((legIndex: number) => {
    // Back on the step you're on now: centre on yourself again and follow.
    if (legIndex === activeTrip?.legIndex) {
      setTripFocusLegIndex(null);
      setMapUserPanned(false);
      return;
    }
    setTripFocusLegIndex(legIndex);
    // Previewing another step pauses auto-follow (Moovit behaviour).
    setMapUserPanned(true);
  }, [activeTrip?.legIndex]);

  /** Recenter map on user during active trip + hide the recenter button. */
  const handleTripRecenter = useCallback(async () => {
    setMapUserPanned(false);
    setTripFocusLegIndex(null);
    await requestCompassPermission();
    await state.locate();
  }, [state]);

  // Refresh map nearby markers when GPS moves meaningfully (~100m).
  const lastNearbyFetchRef = useRef<{ lat: number; lon: number } | null>(null);
  const lastBoardPrefetchRef = useRef(0);
  useEffect(() => {
    const c = state.userLocation ?? state.center;
    const prev = lastNearbyFetchRef.current;
    const moved =
      !prev ||
      Math.abs(prev.lat - c.lat) >= 0.0009 ||
      Math.abs(prev.lon - c.lon) >= 0.0009;
    if (!moved) return;
    lastNearbyFetchRef.current = { lat: c.lat, lon: c.lon };
    void loadNearby(c);
    // Warm the Stations board so opening that tab shows it at once. Not while
    // riding (GPS moves every few seconds) and at most every 2 minutes.
    const now = Date.now();
    if (
      state.userLocation &&
      activeTab !== "nearby" &&
      !tripLive &&
      now - lastBoardPrefetchRef.current > 120_000
    ) {
      lastBoardPrefetchRef.current = now;
      const at = { lat: c.lat, lon: c.lon };
      api
        .nearbyBoard(at.lat, at.lon, 1200)
        .then((r) => saveNearbyBoard({ origin: at, stops: r.stops, savedAt: Date.now() }))
        .catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.userLocation?.lat, state.userLocation?.lon]);

  useEffect(() => {
    void state.locate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Entering Stations focuses the map on you, as if the locate button was pressed.
  const [nearbyRecenterKey, setNearbyRecenterKey] = useState(0);
  useEffect(() => {
    if (activeTab !== "nearby") return;
    if (state.userLocation) setNearbyRecenterKey((k) => k + 1);
    else void state.locate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  const showFullScreenTab =
    activeTab === "favorites" ||
    activeTab === "more" ||
    (activeTab === "lines" && !selectedLineId) ||
    isHomeScreenVisible;

  const openStop = useCallback(
    (stop: Stop) => {
      pushScreen();
      state.openStop(stop);
      setActiveTab(activeTab === "nearby" ? "nearby" : "directions");
      closeLine();
      setShowSearch(false);
    },
    [state, activeTab, pushScreen],
  );

  const openLine = useCallback(
    (line: Line | string, opts?: { replace?: boolean } & LineContext) => {
      if (!opts?.replace) pushScreen();
      // The stop sheet is now behind the line; Back brings it back from history.
      if (state.panel === "stop") state.clearStop();
      void showLine(
        line,
        opts?.stop || opts?.direction !== undefined
          ? { direction: opts.direction, stop: opts.stop }
          : null,
      );
    },
    [pushScreen, showLine, state],
  );

  /** Stop sheet "Route from here / to here": fill that end and open the planner or results. */
  const planFromStop = useCallback(
    (slot: "from" | "to") => {
      const stop = state.selectedStop;
      if (!stop) return;
      const place: Place = { label: stop.name, lat: stop.lat, lon: stop.lon, stopId: stop.id };
      state.selectPlace(place, slot);
      state.clearStop();
      setActiveTab("directions");
      setShowPlanForm(true);
      const other = slot === "from" ? state.to : state.from;
      if (other) {
        void (slot === "from" ? searchRoutes(place, other) : searchRoutes(other, place));
      } else if (slot === "to") {
        void state.useMyLocationAsOrigin().then((origin) => {
          if (origin) void searchRoutes(origin, place);
          // No location (permission off): ask for the starting point instead of doing nothing.
          else setShowPlanForm(true);
        });
      }
    },
    [searchRoutes, state],
  );

  /** Confirm a map-picked place (no stopId) and plan door-to-door with egress walk. */
  const handleMapPickConfirm = useCallback(
    (place: Place) => {
      const slot = mapPickSlot ?? "to";
      setMapPickSlot(null);
      state.selectPlace(place, slot);
      setActiveTab("directions");
      setShowPlanForm(true);
      if (slot === "to") {
        if (state.from) void searchRoutes(state.from, place);
        else {
          void state.useMyLocationAsOrigin().then((origin) => {
            if (origin) void searchRoutes(origin, place);
            // No location (permission off): ask for the starting point instead of doing nothing.
            else setShowPlanForm(true);
          });
        }
      } else if (state.to) {
        void searchRoutes(place, state.to);
      }
    },
    [mapPickSlot, searchRoutes, state],
  );

  /**
   * Tap a destination from the home screen: set it, acquire GPS as origin,
   * then immediately plan the trip. Falls back to PlanForm if no location.
   */
  const handlePlanFromHome = useCallback(
    async (place: Place, seed?: Journey | null) => {
      state.selectPlace(place, "to");
      setActiveTab("directions");
      // Home shortcuts always mean "go now", never an earlier depart-at time.
      state.setWhen("now");
      const origin = await state.useMyLocationAsOrigin();
      if (origin) {
        // The card's trip shows at once; the full list replaces it when it lands.
        void searchRoutes(origin, place, { forceNow: true, seed: seed ? [seed] : undefined });
      } else {
        setShowPlanForm(true);
      }
    },
    [searchRoutes, state],
  );

  /** Home card clock chip: pick a time for this destination, then plan for it. */
  const handlePlanAtTimeFromHome = useCallback((place: Place) => {
    setHomeTimePlace(place);
  }, []);
  const planHomeAtTime = useCallback(
    async (place: Place, action: DepartAtAction) => {
      state.selectPlace(place, "to");
      setActiveTab("directions");
      const origin = await state.useMyLocationAsOrigin();
      if (!origin) {
        setShowPlanForm(true);
        return;
      }
      if (action.type === "departAt") {
        void searchRoutes(origin, place, { leaveAt: action.time, leaveDate: action.date });
      } else if (action.type === "arriveBy") {
        void searchRoutes(origin, place, { arriveBy: action.time, arriveDate: action.date });
      } else {
        void searchRoutes(origin, place, { forceNow: true });
      }
    },
    [searchRoutes, state],
  );

  const replayTrip = useCallback(
    async (from: Place, to: Place) => {
      state.selectPlace(to, "to");
      setActiveTab("directions");
      // "My location → X" means from where I am now, not from where I stood when the
      // trip was saved (it used to plan from the old spot, 15 km away).
      const wasMyLocation =
        !from.stopId && (from.label === "My location" || from.label === t("My location"));
      const origin = (wasMyLocation ? await state.useMyLocationAsOrigin() : null) ?? from;
      if (origin === from) state.selectPlace(from, "from");
      void searchRoutes(origin, to, { forceNow: true });
    },
    [searchRoutes, state],
  );

  // Sheet is only rendered when it has content.
  // Minimized trips still show plan/results/detail under the PiP chip.
  const showDirectionsSheet =
    activeTab === "directions" &&
    !tripLive &&
    (state.panel === "stop" ||
      state.panel === "journeys" ||
      (state.panel === "plan" && showPlanForm));

  // Topbar over map for nearby / plan form — not on home, results, or live trip.
  const showTopbar =
    activeTab === "nearby" ||
    (activeTab === "directions" &&
      !isHomeScreenVisible &&
      state.panel !== "journeys" &&
      !tripLive);

  return (
    <div className={`app app--tab-${activeTab}${showTopbar && !showJourneyDetail ? " app--has-topbar" : ""}`}>
      {showMap && (
        <MapCanvas
          center={state.center}
          stops={mapStops}
          journey={mapJourney}
          userLocation={state.userLocation}
          headingDeg={headingDeg}
          onStopClick={(s) => openStop(s)}
          onMapClick={onMapClick}
          onLocate={() => void handleLocate()}
          fitToJourney={state.panel === "journeys" && activeTab === "directions" && !tripLive}
          fitKey={journeyFitKey}
          lineGeometry={lineGeometry}
          ghostJourneyPolylines={tripLive || showJourneyDetail ? [] : journeyGhostLines}
          ghostJourneyIndices={journeyGhostIndices}
          onGhostClick={tripLive ? undefined : focusJourneyFromMap}
          vehicles={vehicles}
          approachLines={approachLines}
          activeLegIndex={tripLive ? (activeTrip?.legIndex ?? null) : null}
          followUser={
            tripLive &&
            !mapUserPanned &&
            (tripFocusLegIndex == null || tripFocusLegIndex === activeTrip?.legIndex)
          }
          followZoom={
            activeTrip?.phase === "onboard" || activeTrip?.phase === "alight" ? 14.5 : 16
          }
          focusLegIndex={
            tripLive && tripFocusLegIndex != null && tripFocusLegIndex !== activeTrip?.legIndex
              ? tripFocusLegIndex
              : null
          }
          onUserPan={tripLive ? () => setMapUserPanned(true) : undefined}
          showRideStops={showJourneyDetail || tripLive}
          onVehicleClick={vehicleTapEnabled ? focusVehicle : undefined}
          vehicleRoute={vehicleFocus}
          liveFocus={liveFocus}
          liveFocusLoading={vehiclesLoading}
          recenterKey={nearbyRecenterKey}
          onLiveFocusDone={(n) => {
            // Live focus moved the camera — stop auto-follow so it stays on the buses.
            if (n > 0 && tripLive) setMapUserPanned(true);
            setLiveToast((cur) => (cur ? { ...cur, count: n > 0 ? vehiclesCountRef.current : 0 } : cur));
          }}
        />
      )}

      {showMap && !showFullScreenTab && (vehicleFocus || vehicleFocusError) && (
        <VehicleFocusBar
          route={vehicleFocus?.data ?? null}
          error={vehicleFocusError}
          onDismiss={() => {
            setVehicleFocus(null);
            setVehicleFocusError(false);
          }}
        />
      )}

      {showMap && !showFullScreenTab && (
        <LiveToast
          toast={liveToast}
          lines={liveLineLabels}
          failed={Boolean(vehiclesError)}
          onDismiss={dismissLiveToast}
          onTurnOff={turnOffLiveBuses}
        />
      )}

      {/* Recenter button — shown when user has manually panned away during a trip */}
      {tripLive && mapUserPanned && (
        <button
          type="button"
          className="trip-recenter-btn"
          onClick={() => void handleTripRecenter()}
          aria-label={t("Recenter map on my location")}
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="currentColor">
            <path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm8.94 3A8.994 8.994 0 0 0 13 3.06V1h-2v2.06A8.994 8.994 0 0 0 3.06 11H1v2h2.06A8.994 8.994 0 0 0 11 20.94V23h2v-2.06A8.994 8.994 0 0 0 20.94 13H23v-2h-2.06zM12 19c-3.87 0-7-3.13-7-7s3.13-7 7-7 7 3.13 7 7-3.13 7-7 7z" />
          </svg>
        </button>
      )}

      {showFullScreenTab && (
        <main className="tab-screen">
          {activeTab === "favorites" && (
            <FavoritesTab
              onPlanTo={(place) => void handlePlanFromHome(place)}
              onOpenStop={openStop}
              onOpenLine={(id) => void openLine(id)}
              onGoDirections={() => setActiveTab("directions")}
              onAddPlace={() => openSearch("to")}
              searchBias={searchBias}
            />
          )}
          {activeTab === "lines" && (
            <LinesTab
              onOpenLine={(line) => void openLine(line)}
              near={state.userLocation ?? state.center}
              nearIsLive={Boolean(state.userLocation)}
              destination={
                frequentDest ? { label: frequentDest.place.label, journey: frequentDest.journey } : null
              }
            />
          )}
          {activeTab === "more" && (
            <MoreTab onReplayTrip={replayTrip} onOpenSearch={() => openSearch("any")} />
          )}
          {isHomeScreenVisible && (
            <HomeScreen
              frequentDest={frequentDest}
              nearestStop={nearestStop}
              favorites={homeFavorites}
              onOpenSearch={() => openSearch("to")}
              onPlanTo={(place, seed) => void handlePlanFromHome(place, seed)}
              onPlanAtTime={handlePlanAtTimeFromHome}
              onOpenStop={openStop}
              onOpenLineAtStop={(group, stop) =>
                openLine(String(group.route.index), { direction: group.direction, stop })
              }
              onOpenMore={() => setActiveTab("more")}
              onAddFavorite={() => setActiveTab("favorites")}
              onPlanManually={() => setShowPlanForm(true)}
              locationDenied={!state.gpsAllowed && !state.userLocation}
              onRetryLocation={() => void state.locate()}
            />
          )}
        </main>
      )}

      {showTopbar && !showJourneyDetail && (
        <header className="topbar">
          <button
            type="button"
            className="topbar__search"
            onClick={() => openSearch("any")}
            aria-label={t("Search")}
          >
            <Icon name="search" size={22} className="topbar__search-icon" />
            <span className="topbar__search-text">{t("Search stops, lines, places…")}</span>
          </button>
          {/* Recenter lives on the map's own locate button (top end corner). */}
        </header>
      )}

      {showAlerts && <ServiceAlertsBanner alerts={serviceAlerts} onDismiss={dismissAlert} />}

      {/* Active trip — full Live Directions (not minimized) */}
      {activeTab === "directions" && tripLive && activeTrip && (
        <TripProgressSheet
          state={activeTrip}
          onEnd={handleEndTrip}
          onBack={goBack}
          onToggleLiveBuses={
            journeyHasLiveTrackableLeg(activeTrip.journey) ? handleTripLive : undefined
          }
          liveBusesActive={liveBuses}
          liveBusCount={liveBusCount}
          onSelectLeg={handleSelectTripLeg}
          onToggleAlerts={() => setAlertsEnabled(!activeTrip.alertsEnabled)}
          onSelectCorridorLine={selectCorridorLine}
        />
      )}

      {/* Moovit PiP: draggable chip (fixed so it stays across tabs / after reopen) */}
      {tripActive && tripMinimized && activeTrip && (
        <ActiveTripPip
          state={activeTrip}
          onExpand={handleExpandTrip}
          onClose={handleClosePip}
        />
      )}

      {/* Keep results mounted while a journey is open so scroll + compact sticky
          header survive enter/exit (unmount used to orphan the scroll listener). */}
      {showDirectionsSheet && state.panel === "journeys" && (
        <DraggableSheet
          ariaLabel={t("Trip results")}
          className={showJourneyDetail ? "sheet--parked" : undefined}
          withNav
          overlay
          behavior="free"
          initialSnap="half"
          snap={resultsSnap}
          onSnapChange={setResultsSnap}
          enabled={!showJourneyDetail}
        >
          <div className="results" ref={resultsRef} aria-hidden={showJourneyDetail}>
            {/* Top of the results: the full from/to card and time row scroll away
                normally; the filter chips pin to the top, and a one-line from → to
                summary fades in above them. Nothing changes size, so no jump. */}
            <div ref={resultsTopRef} className="results-top">
              <ResultsHeader
                from={state.from}
                to={state.to}
                fromIsCurrentLocation={fromIsCurrentLocation}
                onBack={goBack}
                onSwap={() => {
                  if (!state.from || !state.to) {
                    state.swapEnds();
                    return;
                  }
                  void searchRoutes(state.to, state.from);
                  state.swapEnds();
                }}
                onEditFrom={() => openSearch("from")}
                onEditTo={() => openSearch("to")}
              />
              <ResultsToolbar
                part="row"
                departLabel={departLabel}
                onOpenDepartSheet={() => setShowDepartSheet(true)}
                mapPeek={resultsSnap === "peek"}
                onToggleMapView={() =>
                  setResultsSnap((s) => (s === "peek" ? "full" : "peek"))
                }
                sortMode={sortMode}
                onSortMode={setSortMode}
              />
            </div>
            <div className={`results-sticky${resultsCompact ? " is-compact" : ""}`}>
              {/* Collapsed header: tap the route to scroll back up; tap the time
                  pill to change when to leave (or arrive), like Moovit. */}
              <div className="results-sticky__summary" aria-hidden={!resultsCompact || showJourneyDetail}>
                <button
                  type="button"
                  className="results-sticky__route"
                  dir="auto"
                  tabIndex={resultsCompact && !showJourneyDetail ? 0 : -1}
                  onClick={() => resultsRef.current?.closest(".sheet")?.scrollTo({ top: 0, behavior: "smooth" })}
                >
                  {fromIsCurrentLocation ? t("Current location") : displayPlaceLabel(state.from?.label)}
                  {" ← "}
                  {displayPlaceLabel(state.to?.label)}
                </button>
                <button
                  type="button"
                  className="results-sticky__when"
                  tabIndex={resultsCompact && !showJourneyDetail ? 0 : -1}
                  aria-label={t("Change departure time: {when}", { when: departLabel })}
                  onClick={() => setShowDepartSheet(true)}
                >
                  <ClockIcon size={14} />
                  <span>{departLabel}</span>
                  <Icon name="expand-more" size={16} />
                </button>
              </div>
              <ResultsToolbar
                part="chips"
                departLabel={departLabel}
                onOpenDepartSheet={() => setShowDepartSheet(true)}
                mapPeek={resultsSnap === "peek"}
                onToggleMapView={() =>
                  setResultsSnap((s) => (s === "peek" ? "full" : "peek"))
                }
                sortMode={sortMode}
                onSortMode={setSortMode}
                onOpenPreferences={() => setShowPreferences(true)}
                prefsBadgeCount={prefsBadgeCount}
              />
            </div>

            {state.plan.loading && (
              <p className="muted">
                {apiRetrying
                  ? t("Still searching… the server is waking up, this can take a few seconds.")
                  : journeys.length > 0
                    ? t("Looking for more options…")
                    : t("Finding the best routes…")}
              </p>
            )}
            {!state.plan.loading && journeys.length === 0 && (
              <ResultsEmptyState
                reason={state.plan.reason}
                error={state.plan.error}
                timed={state.when !== "now"}
                onRetry={() => void searchRoutes()}
                onChangeTime={() => setShowDepartSheet(true)}
                onChangeDestination={() => openSearch("to")}
              />
            )}
            {/* No trips at this hour: keep paging earlier / later from here. */}
            {!state.plan.loading &&
              !hasTransitJourney(primaryJourneys) &&
              !state.plan.error &&
              state.plan.reason !== "same_place" &&
              state.plan.reason !== "no_stops_nearby" &&
              state.from &&
              state.to && (
                <div className="results-empty__shift">
                  <ShiftStrip
                    label={emptyShiftLabel}
                    onEarlier={() => void shiftPlan(-1)}
                    onLater={() => void shiftPlan(1)}
                    busy={shiftBusy}
                  />
                </div>
              )}
            {state.plan.error && journeys.length > 0 && (
              <p className="error-text">{state.plan.error}</p>
            )}

            {journeys.length >= 2 && !bestTimeDismissed && (
              <BestTimeCard
                journeys={primaryJourneys}
                onDismiss={() => setBestTimeDismissed(true)}
              />
            )}

            {journeys.length > 0 && (
              <JourneyList
                journeys={journeys}
                insights={tripInsights}
                selected={state.selectedJourney}
                flash={flashJourney}
                departNow={state.when === "now"}
                onSelect={(i) => {
                  setShiftedJourney(null);
                  state.setSelectedJourney(i);
                  setDetailSnap("peek");
                  setJourneyFitKey((k) => k + 1);
                  setShowJourneyDetail(true);
                }}
              />
            )}
          </div>
        </DraggableSheet>
      )}

      {showDirectionsSheet && state.panel === "journeys" && showJourneyDetail && activeJourney ? (
        <>
          <header className="directions-topbar">
            <button
              type="button"
              className="icon-button icon-button--ghost directions-topbar__back"
              onClick={goBack}
              aria-label={t("Back")}
            >
              <Icon name="arrow-back" />
            </button>
            <h1 className="directions-topbar__title">{t("Directions")}</h1>
          </header>
          <DraggableSheet
            ariaLabel={t("Directions")}
            className="sheet--directions"
            withNav
            overlay
            behavior="free"
            initialSnap="peek"
            snap={detailSnap}
            onSnapChange={setDetailSnap}
            grabberOnly
          >
            <DirectionsSheet
              journey={activeJourney}
              transitAlternatives={activeCard?.transitAlternatives}
              lineOptions={lineOptions}
              onPickLine={pickLine}
              departNow={state.when === "now"}
              onEarlier={() => void shiftPlan(-1)}
              onLater={() => void shiftPlan(1)}
              shiftBusy={shiftBusy}
              onStartTrip={handleStartTrip}
              onToggleLiveBuses={
                journeyHasLiveTrackableLeg(activeJourney) ? handleDirectionsLive : undefined
              }
              liveBusesActive={liveBuses}
              liveBusCount={liveBusCount}
              onShare={() => void shareTrip()}
              onStopClick={async (stopId) => {
                const detail = await api.stopDetail(stopId).catch(() => null);
                if (!detail) return;
                pushScreen();
                state.openStop(detail.stop);
              }}
            />
          </DraggableSheet>
        </>
      ) : showDirectionsSheet && state.panel !== "journeys" ? (
        <section
          className={`sheet sheet--with-nav${state.panel === "stop" ? " sheet--stop-detail" : ""}`}
          aria-label={t("Trip planner")}
        >
          {state.panel === "stop" && state.selectedStop ? (
            <div className="sheet-stop-host">
              <StopPanel
                stopId={state.selectedStop.id}
                stopName={state.selectedStop.name}
                stop={state.selectedStop}
                onClose={closeStopScreen}
                onOpenLine={(id, direction) =>
                  openLine(id, { direction, stop: state.selectedStop })
                }
                onSetOrigin={() => planFromStop("from")}
                onSetDestination={() => planFromStop("to")}
              />
            </div>
          ) : state.panel === "plan" && showPlanForm ? (
            <PlanForm
              state={state}
              fromIsCurrentLocation={fromIsCurrentLocation}
              onBack={goBack}
              onEditFrom={() => openSearch("from")}
              onEditTo={() => openSearch("to")}
              onChooseOnMap={() => setMapPickSlot(state.to ? "from" : "to")}
              onOpenPreferences={() => setShowPreferences(true)}
              prefsBadgeCount={prefsBadgeCount}
              onPickRecent={(place) => {
                const slot = state.to && !state.from ? "from" : "to";
                state.selectPlace(place, slot);
                const from = slot === "from" ? place : state.from;
                const to = slot === "to" ? place : state.to;
                if (from && to) void searchRoutes(from, to);
                else if (to)
                  void state.useMyLocationAsOrigin().then((origin) => {
                    if (origin) void searchRoutes(origin, to);
                  });
              }}
              onPlan={() => void searchRoutes()}
            />
          ) : null}
        </section>
      ) : null}

      {activeTab === "nearby" && state.panel !== "stop" && (
        <DraggableSheet
          ariaLabel={t("Nearby stations")}
          className="sheet--stations"
          withNav
          overlay
          damped
          behavior="free"
          initialSnap="half"
          snap={nearbySnap}
          onSnapChange={setNearbySnap}
        >
          <NearbyTab
            center={state.userLocation ?? state.center}
            onOpenStop={openStop}
            onLocate={() => void handleLocate()}
            locating={state.locating}
            hasLocation={Boolean(state.userLocation)}
            mapPeek={nearbySnap === "peek"}
            onToggleMapView={() =>
              setNearbySnap((s) => (s === "peek" ? "half" : "peek"))
            }
          />
        </DraggableSheet>
      )}

      {activeTab === "nearby" && state.panel === "stop" && state.selectedStop && (
        <section
          className="sheet sheet--overlay sheet--with-nav sheet--stop-detail"
          aria-label={t("Stop")}
        >
          <div className="sheet__grabber" aria-hidden="true" />
          <StopPanel
            stopId={state.selectedStop.id}
            stopName={state.selectedStop.name}
            stop={state.selectedStop}
            onClose={closeStopScreen}
            onOpenLine={(id, direction) =>
              openLine(id, { direction, stop: state.selectedStop })
            }
            onSetOrigin={() => planFromStop("from")}
            onSetDestination={() => planFromStop("to")}
          />
        </section>
      )}

      {activeTab === "lines" && selectedLineId && (
        <section
          className={`sheet sheet--overlay sheet--with-nav sheet--line-detail${lineSheetPeek ? " is-live-peek" : ""}`}
          aria-label={t("Line detail")}
          // Any touch on the lowered sheet brings the stop list back up.
          onPointerDown={() => lineSheetPeek && setLineSheetPeek(false)}
        >
          <LineDetailPanel
            // Remount when the same line is reopened from another stop / direction.
            key={`${selectedLineId}|${lineContext?.direction ?? ""}|${lineContext?.stop?.id ?? ""}`}
            lineId={selectedLineId}
            initialDirection={lineContext?.direction}
            anchorStop={lineContext?.stop}
            timetableStop={lineTimetableStop}
            onOpenTimetable={setLineTimetableStop}
            onCloseTimetable={() => setLineTimetableStop(null)}
            onClose={closeLineScreen}
            onOpenStop={openStop}
            onGeometryChange={setLineGeometry}
            // Opposite-corridor route: keep "this stop" focused.
            onSwitchLine={(id) => openLine(id, { replace: true, stop: lineContext?.stop })}
            onLineLoaded={(line) => {
              // Ignore late loads after the sheet was closed or switched.
              if (line.id !== selectedLineId && String(line.index) !== selectedLineId) return;
              setFocusedLineKeys(liveKeysForRoute(line));
            }}
            onLiveLocation={(stop) => {
              // Lower the sheet so the buses heading to this stop are visible.
              setLineSheetPeek(true);
              // Scope the blink to this line only — never a closer leftover favourite/plan bus.
              requestLiveFocus(stop, focusedLineKeys);
            }}
            onStartLineRide={(journey) => {
              if (tripActive) {
                setPendingLineRide(journey);
                setShowTripConfirm(true);
                return;
              }
              captureLiveReturn();
              startTrip(journey);
              closeLine();
              setActiveTab("directions");
              setTripMinimized(false);
              setShowJourneyDetail(false);
              setTripFocusLegIndex(null);
              setMapUserPanned(false);
            }}
          />
        </section>
      )}

      {!tripLive && (
        <BottomNavigation
          activeTab={activeTab}
          onTabChange={(tab) => {
            screenStackRef.current = [];
            setActiveTab(tab);
            if (tab !== "lines") {
              closeLine();
            }
            // A tab press opens that tab's main screen: a stop picked in
            // Stations must not follow you to Directions (or stay open).
            if (state.panel === "stop") {
              state.clearStop();
            }
            if (tab === "nearby") {
              setNearbySnap("half");
            }
            // Return to home screen when tapping Directions from another tab
            if (tab === "directions") {
              setShowPlanForm(false);
            }
          }}
        />
      )}

      {showPreferences && (
        <PreferencesSheet
          sortMode={sortMode}
          onSortMode={(mode) => {
            setSortMode(mode);
            setShowPreferences(false);
          }}
          onClose={() => setShowPreferences(false)}
          onTransportPrefsChange={setTransportPrefs}
        />
      )}

      {homeTimePlace && (
        <DepartAtSheet
          startMode="depart"
          onClose={() => setHomeTimePlace(null)}
          onSelect={(action) => void planHomeAtTime(homeTimePlace, action)}
        />
      )}

      {showDepartSheet && (
        <DepartAtSheet
          onClose={() => setShowDepartSheet(false)}
          onSelect={handleDepartAction}
          // Straight to the time form with a Depart at / Arrive by switch and a
          // "Leave now" button — the same form the home card's clock opens.
          startMode={state.arriveByTime ? "arrive" : "depart"}
          showNow
          initial={
            state.arriveByTime
              ? { time: state.arriveByTime, date: state.planDate }
              : state.when === "leave" && state.departTime
                ? { time: state.departTime, date: state.planDate }
                : undefined
          }
        />
      )}

      {showTripConfirm && (
        <ConfirmReplaceTrip
          onConfirm={handleConfirmReplaceTrip}
          onCancel={() => {
            setShowTripConfirm(false);
            setPendingLineRide(null);
          }}
        />
      )}

      {mapPickSlot && (
        <MapLocationPicker
          initialCenter={searchBias ?? state.center}
          slot={mapPickSlot}
          onCancel={() => setMapPickSlot(null)}
          onConfirm={handleMapPickConfirm}
        />
      )}

      {showSearch && (
        <GlobalSearch
          bias={searchBias}
          target={searchTarget}
          onClose={() => setShowSearch(false)}
          onChooseOnMap={() => {
            setMapPickSlot(searchTarget === "from" ? "from" : "to");
            setShowSearch(false);
          }}
          onPickCurrentLocation={() => {
            void state.useMyLocationAsOrigin().then((origin) => {
              if (origin && state.to) void searchRoutes(origin, state.to);
            });
          }}
          onPickStop={(stop) => {
            const place: Place = {
              label: stop.name,
              lat: stop.lat,
              lon: stop.lon,
              stopId: stop.id,
            };
            if (searchTarget === "from") {
              state.selectPlace(place, "from");
              if (state.to) void searchRoutes(place, state.to);
            } else if (searchTarget === "to") {
              state.selectPlace(place, "to");
              setActiveTab("directions");
              if (state.from) void searchRoutes(state.from, place);
              else {
                void state.useMyLocationAsOrigin().then((origin) => {
                  if (origin) void searchRoutes(origin, place);
                  // No location (permission off): ask for the starting point instead of doing nothing.
                  else setShowPlanForm(true);
                });
              }
            } else {
              openStop(stop);
            }
          }}
          onPickPlace={(place) => {
            if (searchTarget === "from") {
              state.selectPlace(place, "from");
              if (state.to) void searchRoutes(place, state.to);
            } else if (searchTarget === "to") {
              state.selectPlace(place, "to");
              setActiveTab("directions");
              if (state.from) void searchRoutes(state.from, place);
              else {
                void state.useMyLocationAsOrigin().then((origin) => {
                  if (origin) void searchRoutes(origin, place);
                  // No location (permission off): ask for the starting point instead of doing nothing.
                  else setShowPlanForm(true);
                });
              }
            } else {
              state.selectPlace(place, "to");
              setActiveTab("directions");
              void state.useMyLocationAsOrigin().then((origin) => {
                if (origin) void searchRoutes(origin, place);
                // No location (permission off): ask for the starting point instead of doing nothing.
                else setShowPlanForm(true);
              });
            }
          }}
          onPickLine={(line) => void openLine(line)}
        />
      )}
    </div>
  );
}

interface PlanFormProps {
  state: AppState;
  fromIsCurrentLocation: boolean;
  onBack: () => void;
  onEditFrom: () => void;
  onEditTo: () => void;
  onChooseOnMap: () => void;
  onOpenPreferences: () => void;
  prefsBadgeCount: number;
  onPickRecent: (place: Place) => void;
  onPlan: () => void;
}

/**
 * From · To planner — same chrome as the results screen (stacked origin/destination
 * card + swap + preferences). Fields open the shared search screen; recents below.
 */
function PlanForm({
  state,
  fromIsCurrentLocation,
  onBack,
  onEditFrom,
  onEditTo,
  onChooseOnMap,
  onOpenPreferences,
  prefsBadgeCount,
  onPickRecent,
  onPlan,
}: PlanFormProps) {
  const recents = state.recent.filter(
    (p) => p.label !== state.to?.label && p.label !== state.from?.label,
  );
  return (
    <div className="planner">
      <ResultsHeader
        from={state.from}
        to={state.to}
        fromIsCurrentLocation={fromIsCurrentLocation}
        onBack={onBack}
        onSwap={state.swapEnds}
        onEditFrom={onEditFrom}
        onEditTo={onEditTo}
        onOpenPreferences={onOpenPreferences}
        prefsBadgeCount={prefsBadgeCount}
      />

      {state.from && state.to ? (
        <button
          type="button"
          className="planner__go"
          disabled={state.plan.loading}
          onClick={onPlan}
        >
          {state.plan.loading ? t("Planning…") : t("Find routes")}
        </button>
      ) : null}

      <div className="planner__list">
        <button type="button" className="suggestions__row" onClick={onChooseOnMap}>
          <span className="suggestions__icon suggestions__icon--pin" aria-hidden="true">
            <Icon name="map" size={18} />
          </span>
          <span className="suggestions__text">
            <span className="suggestions__name">{t("Choose on map")}</span>
          </span>
        </button>

        {recents.length > 0 && (
          <section className="global-search__section">
            <h3>{t("Recent")}</h3>
            {recents.map((place) => (
              <button
                key={`${place.label}-${place.lat}-${place.lon}`}
                type="button"
                className="suggestions__row"
                onClick={() => onPickRecent(place)}
              >
                <span className="suggestions__icon" aria-hidden="true">
                  <Icon name="history" size={18} />
                </span>
                <span className="suggestions__text">
                  <span className="suggestions__name">{displayPlaceLabel(place.label)}</span>
                </span>
              </button>
            ))}
          </section>
        )}
      </div>

      {state.plan.error && state.plan.error !== "offline" && state.plan.error !== "failed" && (
        <p className="error-text">{state.plan.error}</p>
      )}
    </div>
  );
}
