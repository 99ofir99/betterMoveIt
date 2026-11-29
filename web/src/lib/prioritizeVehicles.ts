/**
 * Pick which live vehicles to show on the map:
 * favourite-line matches (preferredOnly), or nearby + preferred when mixed.
 */

import type { FavoriteLine, Journey, LatLon, RouteInfo, VehiclePosition } from '../types';
import { modeFamilyForRoute } from './transportMode';
import { haversine } from './tripGuidance';
import type { PrioritizeVehiclesOptions, RankedVehicle } from './prioritizeVehiclesTypes';

const DEFAULT_LIMIT = 100;
const DEFAULT_NEARBY_QUOTA = 70;

/** Exact LineRef / GTFS route_id key: `id:<gtfsId>` or `id:<gtfsId>|<label>`. */
const ID_PREFIX = 'id:';

export function normalizeLineKey(value: string): string {
  return value.trim().toLowerCase();
}

/** Build a set of line tokens used to match vehicle.lineName / routeId. */
export function toPreferredKeySet(keys: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const key of keys) {
    const n = normalizeLineKey(key);
    if (n) out.add(n);
  }
  return out;
}

/** Separator for operator-scoped keys: `${agencyId}|${line}`. */
const SCOPE_SEP = '|';

type LiveRouteRef = Pick<RouteInfo, 'type' | 'typeName' | 'shortName' | 'displayName'> & {
  agencyId?: string;
  gtfsId?: string;
  oppositeGtfsId?: string;
};

/** Tel Aviv light rail (Tevel) agency — the only tram that reports GPS today. */
const TEVEL_AGENCY_ID = '22';

/**
 * Buses and Tel Aviv light rail (Tevel R1/R3) report Live location. Light rail
 * shares numbers with buses ("R1" is GTFS short name "1", like Dan bus 1), so a
 * tram is only tracked by its exact GTFS route_id (== SIRI LineRef), never by
 * name. Jerusalem's tram and trains send no live positions.
 */
export function isLiveTrackableRoute(route: LiveTrackRef): boolean {
  const family = modeFamilyForRoute(route);
  if (family === 'bus') return true;
  if (family !== 'tram' || !(route.gtfsId ?? '').trim()) return false;
  const agency = (route.agencyId ?? '').trim();
  return agency ? agency === TEVEL_AGENCY_ID : /^R\d/i.test(route.displayName ?? '');
}

type LiveTrackRef = Pick<RouteInfo, 'type' | 'typeName'> &
  Partial<Pick<RouteInfo, 'gtfsId' | 'agencyId' | 'displayName'>>;

/** True for light-rail vehicles (server tags them `mode: 'tram'`). */
export function isTramVehicle(v: Pick<VehiclePosition, 'mode'>): boolean {
  return v.mode === 'tram';
}

/** Map label for a vehicle: "R1" for Tevel trams, the line number for buses. */
export function vehicleLabel(v: Pick<VehiclePosition, 'mode' | 'lineName' | 'routeId'>): string {
  const name = v.lineName || v.routeId || '';
  return isTramVehicle(v) && /^\d+$/.test(name) ? `R${name}` : name;
}

/**
 * Match keys for one route. Prefer the GTFS / SIRI LineRef so two corridors that
 * share a published number (e.g. two "19"s in different cities) stay distinct.
 * Fall back to operator-scoped short name when gtfsId is missing (old stores /
 * favourites).
 */
function idKey(gtfsId: string, name: string): string {
  return name ? `${ID_PREFIX}${gtfsId}${SCOPE_SEP}${name}` : `${ID_PREFIX}${gtfsId}`;
}

export function liveKeysForRoute(route: LiveRouteRef): string[] {
  if (!isLiveTrackableRoute(route)) return [];
  const gtfsId = (route.gtfsId ?? '').trim();
  const bus = modeFamilyForRoute(route) === 'bus';
  // Label suffix is display-only: trams read "R1", not "1".
  const name = ((bus ? route.shortName || route.displayName : route.displayName || route.shortName) || '').trim();
  if (gtfsId) {
    // Label suffix is display-only (liveKeyLabel); matching uses the id part.
    const keys = [idKey(gtfsId, name)];
    const opposite = (route.oppositeGtfsId ?? '').trim();
    if (opposite && opposite !== gtfsId) keys.push(idKey(opposite, name));
    return keys;
  }
  // Without a route_id a tram would match bus numbers ("1" = R1 = Dan 1).
  if (!name || !bus) return [];
  const agency = (route.agencyId ?? '').trim();
  return [agency ? `${agency}${SCOPE_SEP}${name}` : name];
}

/** Human label for a match key ("5|18" → "18", "id:12345|19" → "19"). */
export function liveKeyLabel(key: string): string {
  if (key.startsWith(ID_PREFIX)) {
    const rest = key.slice(ID_PREFIX.length);
    const sep = rest.indexOf(SCOPE_SEP);
    return sep >= 0 ? rest.slice(sep + 1) : rest;
  }
  const sep = key.indexOf(SCOPE_SEP);
  return sep >= 0 ? key.slice(sep + 1) : key;
}

/** True when any transit leg of the journey can show Live location. */
export function journeyHasLiveTrackableLeg(journey: Journey | null | undefined): boolean {
  return Boolean(
    journey?.legs.some((leg) => leg.mode === 'transit' && isLiveTrackableRoute(leg.route))
  );
}

/** Collect live-bus match keys from planned / active journeys (bus legs only). */
export function lineKeysFromJourneys(journeys: Iterable<Journey | null | undefined>): string[] {
  const keys: string[] = [];
  for (const journey of journeys) {
    if (!journey) continue;
    for (const leg of journey.legs) {
      if (leg.mode !== 'transit') continue;
      keys.push(...liveKeysForRoute(leg.route));
    }
  }
  return keys;
}

/**
 * Live-match keys for the next boardable bus leg at/after `fromLeg`.
 * Includes clamped corridor alternatives for that transit slot so any of the
 * acceptable lines can receive the Live location ping.
 */
export function lineKeysForNextLiveLeg(
  journey: Journey | null | undefined,
  fromLeg = 0,
  transitAlternatives?: RouteInfo[][],
): string[] {
  if (!journey) return [];
  const start = Math.max(0, fromLeg);
  let transitIdx = -1;
  for (let i = 0; i < journey.legs.length; i++) {
    const leg = journey.legs[i];
    if (leg.mode !== 'transit') continue;
    transitIdx++;
    if (i < start) continue;
    if (!isLiveTrackableRoute(leg.route)) continue;
    const alts = transitAlternatives?.[transitIdx];
    const routes = alts && alts.length > 0 ? alts : [leg.route];
    return routes.flatMap((route) => liveKeysForRoute(route));
  }
  return [];
}

/** Collect match tokens from saved favourite lines (bus lines only). */
export function lineKeysFromFavoriteLines(favorites: Iterable<FavoriteLine>): string[] {
  const keys: string[] = [];
  for (const fav of favorites) {
    keys.push(...liveKeysForRoute(fav.line));
    // Old favourites saved display names like "184 Dan" without an agency id.
    if (!fav.line.gtfsId && !fav.line.agencyId && modeFamilyForRoute(fav.line) === 'bus' && fav.line.displayName) {
      keys.push(fav.line.displayName);
    }
  }
  return keys;
}

/** True when `label` equals `key`, or starts with `key` + a delimiter. */
function labelMatchesKey(label: string, key: string): boolean {
  if (!label || !key) return false;
  if (label === key) return true;
  // Avoid "5" matching "55" — require a separator after the key.
  return (
    label.startsWith(`${key} `) ||
    label.startsWith(`${key}-`) ||
    label.startsWith(`${key}/`) ||
    key.startsWith(`${label} `) ||
    key.startsWith(`${label}-`)
  );
}

/** Extract the GTFS / SIRI LineRef from an `id:…` preferred key. */
function gtfsIdFromPreferredKey(key: string): string {
  if (!key.startsWith(ID_PREFIX)) return '';
  const rest = key.slice(ID_PREFIX.length);
  const sep = rest.indexOf(SCOPE_SEP);
  return sep >= 0 ? rest.slice(0, sep) : rest;
}

export function vehicleMatchesPreferred(
  vehicle: VehiclePosition,
  preferred: Set<string>
): boolean {
  if (!preferred.size) return false;

  const routeId = vehicle.routeId ? normalizeLineKey(vehicle.routeId) : '';
  if (routeId) {
    for (const key of preferred) {
      const id = gtfsIdFromPreferredKey(key);
      if (id && id === routeId) return true;
    }
  }

  // Legacy name / operator keys (no gtfsId on the favourite or journey leg).
  // Trams match by route_id only: their "1" is R1, not bus 1.
  if (isTramVehicle(vehicle)) return false;
  const line = vehicle.lineName ? normalizeLineKey(vehicle.lineName) : '';
  if (!line) return false;
  const op = vehicle.operatorRef ? normalizeLineKey(vehicle.operatorRef) : '';
  if (op && preferred.has(`${op}${SCOPE_SEP}${line}`)) return true;
  for (const key of preferred) {
    if (key.startsWith(ID_PREFIX)) continue;
    const sep = key.indexOf(SCOPE_SEP);
    if (sep >= 0) {
      // Operator-scoped key: only a vehicle without an operator (old feed) may
      // fall back to the bare line number.
      if (!op && labelMatchesKey(line, key.slice(sep + 1))) return true;
      continue;
    }
    if (labelMatchesKey(line, key)) return true;
  }
  return false;
}

function rankVehicle(
  vehicle: VehiclePosition,
  near: LatLon | null,
  preferred: Set<string>
): RankedVehicle {
  return {
    vehicle,
    distanceM: near ? haversine(near, { lat: vehicle.lat, lon: vehicle.lon }) : Number.POSITIVE_INFINITY,
    preferred: vehicleMatchesPreferred(vehicle, preferred),
  };
}

function byDistance(a: RankedVehicle, b: RankedVehicle): number {
  return a.distanceM - b.distanceM;
}

/**
 * Keep up to `limit` vehicles.
 * With `preferredOnly`, only preferred matches (nearest first).
 * Otherwise: nearby quota, then preferred, then fill by distance.
 */
export function prioritizeVehicles(
  vehicles: VehiclePosition[],
  opts: PrioritizeVehiclesOptions
): VehiclePosition[] {
  if (!vehicles.length) return [];

  const limit = opts.limit ?? DEFAULT_LIMIT;
  const preferred = toPreferredKeySet(opts.preferredKeys);
  const ranked = vehicles.map((v) => rankVehicle(v, opts.near, preferred));

  if (opts.preferredOnly) {
    if (!preferred.size) return [];
    return ranked
      .filter((r) => r.preferred)
      .sort(byDistance)
      .slice(0, limit)
      .map((r) => r.vehicle);
  }

  const nearbyQuota = Math.min(opts.nearbyQuota ?? DEFAULT_NEARBY_QUOTA, limit);
  const byDist = [...ranked].sort(byDistance);
  const preferredByDist = ranked.filter((r) => r.preferred).sort(byDistance);

  const picked = new Map<string, RankedVehicle>();

  for (const row of byDist) {
    if (picked.size >= nearbyQuota) break;
    picked.set(row.vehicle.vehicleId, row);
  }

  for (const row of preferredByDist) {
    if (picked.size >= limit) break;
    if (!picked.has(row.vehicle.vehicleId)) picked.set(row.vehicle.vehicleId, row);
  }

  for (const row of byDist) {
    if (picked.size >= limit) break;
    if (!picked.has(row.vehicle.vehicleId)) picked.set(row.vehicle.vehicleId, row);
  }

  return [...picked.values()]
    .sort((a, b) => {
      if (a.preferred !== b.preferred) return a.preferred ? -1 : 1;
      return a.distanceM - b.distanceM;
    })
    .map((r) => r.vehicle);
}
