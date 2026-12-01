/**
 * Shared types for BetterMoveIt.
 * API response shapes mirror the RAPTOR server / GTFS store.
 */

export interface LatLon {
  lat: number;
  lon: number;
}

export interface Stop {
  index?: number;
  id: string;
  name: string;
  nameEn?: string;
  lat: number;
  lon: number;
  code?: string;
  parent?: string;
  distance?: number;
}

export interface Place extends LatLon {
  label: string;
  stopId?: string;
}

export interface RouteInfo {
  index: number;
  /** GTFS route_id (== SIRI LineRef). Unique per corridor; shortName is not. */
  gtfsId?: string;
  /** Paired opposite-direction GTFS route_id, when the feed splits A→B / B→A. */
  oppositeGtfsId?: string;
  shortName: string;
  displayName: string;
  longName: string;
  agency: string;
  /** GTFS agency_id (== SIRI OperatorRef) for live-bus matching. */
  agencyId?: string;
  color?: string | null;
  type: number;
  typeName: string;
  trips?: number;
  /** A whole train line (all its trains), not one train. */
  trainLine?: boolean;
}

export interface IntermediateStop {
  id: string;
  name: string;
  /** Public stop code (sign number). */
  code?: string;
  arrival: number;
  departure: number;
  /** Stop coordinates — used for live "current stop" rail (Moovit). */
  lat?: number;
  lon?: number;
}

export interface LegPoint {
  lat: number;
  lon: number;
  stopId?: string;
}

export interface WalkLeg {
  mode: "walk";
  fromName?: string;
  toName?: string;
  from?: LegPoint;
  to?: LegPoint;
  distanceM: number;
  durationSec: number;
  /** Polyline vertices as [lat, lon] (app API convention; MapLibre swaps in MapCanvas). */
  geometry?: [number, number][];
}

export interface TransitLeg {
  mode: "transit";
  route: RouteInfo;
  headsign: string;
  fromName: string;
  toName: string;
  from: LegPoint;
  to: LegPoint;
  departure: number;
  arrival: number;
  durationSec: number;
  intermediateStops: IntermediateStop[];
  /** Shape slice from planner; each pair is [lat, lon]. */
  geometry?: [number, number][];
  tripId?: string;
  /** Planner's trip index: the same id stop boards put on each departure (`next[].tripId`). */
  tripIndex?: number;
  /** Runs tomorrow (the planner rolled over after tonight's last bus). */
  nextDay?: boolean;
  /** ISO date (Israel) these clock times belong to, when known. */
  serviceDate?: string;
  /**
   * Set once live data was applied (lib/liveJourney.ts): `departure`, `arrival` and the
   * stop times are then the expected ones, and the timetable ones are kept below.
   */
  live?: LegLive;
  scheduledDeparture?: number;
  scheduledArrival?: number;
  /** Live times say the previous ride arrives too late to catch this one. */
  connectionAtRisk?: boolean;
}

/** Live state of a planned ride (one delay for the whole trip). */
export interface LegLive {
  /** Seconds late (+) or early (−) against the timetable. */
  delaySec: number;
  confidence: ArrivalConfidence;
  source: ArrivalSource;
  /** The bus has already left the boarding stop. */
  passed: boolean;
  lastUpdated?: number;
  vehicleId?: string;
}

/** `/api/trips/live` answer for one planned ride. */
export interface TripLive {
  trip: number;
  /** Timetable time (epoch seconds) the trip leaves the boarding stop. */
  at: number;
  live: boolean;
  passed?: boolean;
  finished?: boolean;
  delaySec?: number;
  confidence?: ArrivalConfidence;
  source?: ArrivalSource;
  signalAgeSec?: number;
  lastUpdated?: number;
  vehicleId?: string;
  offRoute?: boolean;
}

export type Leg = WalkLeg | TransitLeg;

export interface Journey {
  legs: Leg[];
  legSignature?: string;
  transitKey?: string;
  departSeconds: number;
  arrivalSeconds: number;
  durationSec: number;
  transfers: number;
  walkSec?: number;
  walkMeters: number;
  transitSec?: number;
  routes?: string[];
  primaryRouteColor?: string | null;
  /** Total fare in ILS when the planner supplies one (UI omits the price otherwise). */
  fareIls?: number;
  kind?: "fastest" | "fewest" | "best" | string;
  /** Leaves tomorrow: no more service today, so the planner searched the next day. */
  nextDay?: boolean;
  /** ISO date (Israel) these clock times belong to, when known. */
  serviceDate?: string;
  /** Timetable values, kept when live delays were applied (lib/liveJourney.ts). */
  scheduledDepartSeconds?: number;
  scheduledArrivalSeconds?: number;
  scheduledDurationSec?: number;
}

export interface PlanResponse {
  journeys: Journey[];
  reason?: string;
  elapsedMs?: number;
  query?: unknown;
  /** Server rolled "depart now" over to tomorrow morning. */
  nextDay?: boolean;
  /** Feed date (YYYYMMDD) the journeys' clock times belong to. */
  serviceDate?: number;
  /** Live state of the planned rides at search time (seeds lib/tripLive). */
  live?: TripLive[];
}

export interface SearchResult {
  kind: "stop" | "line" | "place";
  /** Stops: metres from the point the search was biased to (the rider). */
  distance?: number;
  id?: string;
  name: string;
  nameEn?: string;
  lat?: number;
  lon?: number;
  code?: string;
  label?: string;
  shortName?: string;
  longName?: string;
  displayName?: string;
  color?: string | null;
  type?: number;
  typeName?: string;
  agency?: string;
  /** GTFS agency_id — picks the operator colour of the line badge. */
  agencyId?: string;
  index?: number;
}

/** Moovit ETA confidence from GPS freshness (Arrival Time Accuracy Guide). */
export type ArrivalConfidence = 'high' | 'medium' | 'low' | 'off_route' | 'none';

/** Where the displayed minutes come from when live GPS is absent. */
export type ArrivalSource = 'live' | 'schedule' | 'historical';

export interface DepartureNext {
  minutes: number;
  /** Expected clock time (timetable + live delay), seconds since midnight. */
  departure: number;
  /** Timetable clock time. */
  scheduled?: number;
  tripId: number;
  /**
   * True when a live vehicle GPS location backs this ETA
   * (any of green / yellow / red / off-route).
   */
  live?: boolean;
  /** Moovit accuracy tier — drives green / yellow / red / black. */
  confidence?: ArrivalConfidence;
  /** Disclose schedule vs historical when confidence is none (black). */
  source?: ArrivalSource;
  /**
   * Minutes late (positive) or early (negative) vs AimedArrivalTime,
   * when both aimed and expected are available from SIRI.
   */
  delayMin?: number;
  /** Seconds since the vehicle GPS signal was last received. */
  signalAgeSec?: number;
  /** Epoch ms of last GPS ping (for "Updated Xs ago"). */
  lastUpdated?: number;
  vehicleId?: string;
  /** True when the vehicle has diverted from its GTFS shape. */
  offRoute?: boolean;
}

export interface DepartureGroup {
  route: RouteInfo;
  headsign: string;
  direction: number;
  /** Boarding platform / bay, when the feed provides one. */
  platform?: string | null;
  next: DepartureNext[];
  /** True when at least one departure in this group has GPS-backed live data. */
  siri?: boolean;
  live?: boolean;
}

export interface StopDeparturesResponse {
  stop: Stop;
  time: { dateInt: number; seconds: number; dow: number };
  departures: DepartureGroup[];
  rawCount: number;
  /** Only when `departures` is empty: the first scheduled departure in the next week. */
  nextDeparture?: {
    dayOffset: number;
    departure: number;
    minutes: number;
    headsign: string;
    route: RouteInfo;
  } | null;
}

export interface StopDetailResponse {
  stop: Stop;
  routes: RouteInfo[];
}

export interface HealthResponse {
  ok: boolean;
  counts: Record<string, number>;
  loadMs?: number;
  indexMs?: number;
  generatedAt?: string;
  bbox?: number[] | { minLat: number; maxLat: number; minLon: number; maxLon: number };
  agencies?: unknown[];
  siri?: boolean;
}

/** Bottom-nav tabs — Moovit-style shell. */
export type TabName = "favorites" | "lines" | "directions" | "nearby" | "more";

export interface Line {
  id: string;
  index: number;
  /** GTFS route_id (== SIRI LineRef). Unique per corridor; shortName is not. */
  gtfsId?: string;
  /** Paired opposite-direction GTFS route_id, when the feed splits A→B / B→A. */
  oppositeGtfsId?: string;
  shortName: string;
  longName: string;
  displayName: string;
  type: number;
  typeName: string;
  color?: string | null;
  agency?: string;
  /** GTFS agency_id (== SIRI OperatorRef) for live-bus matching. */
  agencyId?: string;
  /** A whole train line (all its trains), not one train. */
  trainLine?: boolean;
}

export interface LineDirectionOption {
  direction: number;
  headsign: string;
}

export interface LineDetailResponse {
  line: Line;
  stops: Stop[];
  /** Line shape from server as [lat, lon][] (MapCanvas converts for GeoJSON). */
  geometry?: [number, number][];
  headsign?: string;
  direction?: number;
  directions?: LineDirectionOption[];
  /** Paired opposite-corridor GTFS route when A↔B / B↔A are separate rows. */
  oppositeLineId?: string | null;
}

export interface LineScheduleStop extends Stop {
  next: Array<{ departure: number; minutes: number; headsign: string; tripId: number }>;
}

/** GET /api/lines/:id/timetable — one stop, one day. */
export interface LineTimetableResponse {
  line: Line;
  stop: Stop;
  /** 0 = today (from now on), 1 = tomorrow, … */
  day: number;
  /** Day of week of that day (0 = Sunday). */
  dow: number;
  departures: Array<{ departure: number; headsign: string; tripId: number; nextDay: boolean }>;
}

export interface LineScheduleResponse {
  line: Line;
  headsign?: string;
  direction?: number;
  directions?: LineDirectionOption[];
  /** Paired opposite-corridor GTFS route when A↔B / B↔A are separate rows. */
  oppositeLineId?: string | null;
  stops: LineScheduleStop[];
  time: { dateInt: number; seconds: number; dow: number };
}

export interface NearbyStopBoard extends Stop {
  distance?: number;
  departures?: Array<{
    route: RouteInfo;
    headsign: string;
    minutes: number | null;
    next: Array<{ minutes: number; departure: number; tripId: number }>;
  }>;
}

export interface VehiclesResponse {
  configured: boolean;
  vehicles: VehiclePosition[];
  updatedAt: number | null;
  error: string | null;
}

export interface ServiceAlert {
  id: string;
  title: string;
  description: string;
  severity: "info" | "warning" | "critical";
  affectedRoutes: string[];
  startTime?: string;
  endTime?: string;
}

export interface VehiclePosition {
  vehicleId: string;
  routeId: string;
  lineName?: string;
  /** SIRI OperatorRef (== GTFS agency_id). */
  operatorRef?: string;
  lat: number;
  lon: number;
  bearing?: number;
  speed?: number;
  timestamp: number;
  /** When MOT answered the request that carried this fix (raw feed); see vehicleAge.ts. */
  feedAt?: number;
  stopCode?: string;
  /** 'tram' for light rail (Tevel R1/R3); absent for buses. */
  mode?: 'tram';
  /** Client-only: drawn faint because it is not the line of the trip step on screen. */
  faded?: boolean;
}

/** GET /api/vehicles/route — the line pattern a live bus is driving. */
export interface VehicleRouteResponse {
  lineId: string;
  line: RouteInfo;
  headsign: string;
  direction: number;
  stops: Array<Stop & { passed: boolean }>;
  /** Shape already driven, [lat, lon][] (ends at the bus). */
  traveled: [number, number][];
  /** Shape still ahead, [lat, lon][] (starts at the bus). */
  ahead: [number, number][];
}

export interface SavedTrip {
  id: string;
  name: string;
  from: Place;
  to: Place;
  createdAt: string;
  lastUsed?: string;
}

export interface FavoritePlace {
  id: string;
  kind: "home" | "work" | "custom";
  label: string;
  place: Place;
}

export interface FavoriteStop {
  id: string;
  stop: Stop;
}

export interface FavoriteLine {
  id: string;
  line: Line;
  stopId?: string;
  stopName?: string;
}
