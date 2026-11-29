/**
 * MOT SIRI-SM live feed client.
 * With MOT_KEY, uses Ministry of Transport SIRI-SM.
 * Without a key, falls back to Hasadna Open Bus Stride vehicle locations.
 */

import { fetchHasadnaVehicles, hasadnaConfigured } from './hasadna.js';

const MOT_KEY = process.env.MOT_KEY || process.env.MOT_SIRI_KEY || '';
const MOT_SIRI_URL =
  process.env.MOT_SIRI_URL ||
  'https://moran.mot.gov.il/Channels/HTTPChannel/SmQuery/2.8/json';

const MOT_CACHE_TTL_MS = Number(process.env.MOT_VEHICLE_CACHE_MS || 8_000);

let cache = { at: 0, vehicles: [], error: null };
/** @type {Promise<void> | null} */
let motInflight = null;

/**
 * True when the vehicle feed names each bus's timetable trip (Hasadna: scheduled start +
 * distance along the route), so arrivals are computed per trip in liveTrips.js.
 */
export const tripLiveFeed = !MOT_KEY;

export function siriConfigured() {
  return Boolean(MOT_KEY) || hasadnaConfigured();
}

function motResponse(bbox, routeId) {
  return {
    configured: true,
    vehicles: filterVehicles(cache.vehicles, bbox, routeId),
    updatedAt: cache.at || null,
    error: cache.error,
  };
}

async function refreshMotVehicles() {
  const now = Date.now();
  const url = new URL(MOT_SIRI_URL);
  url.searchParams.set('Key', MOT_KEY);
  url.searchParams.set('MonitoringRef', 'AllActiveTripsFilter');
  url.searchParams.set('StopVisitDetailLevel', 'normal');

  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'BetterMoveIt/1.0' },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) throw new Error(`SIRI HTTP ${res.status}`);
    const json = await res.json();
    const visits =
      json?.Siri?.ServiceDelivery?.StopMonitoringDelivery?.[0]?.MonitoredStopVisit ?? [];
    const vehicles = [];
    for (const v of visits) {
      const j = v.MonitoredVehicleJourney;
      if (!j?.VehicleLocation) continue;
      const lat = Number(j.VehicleLocation.Latitude);
      const lon = Number(j.VehicleLocation.Longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      vehicles.push({
        vehicleId: String(j.VehicleRef ?? `${j.LineRef}-${lat}-${lon}`),
        routeId: String(j.LineRef ?? ''),
        lineName: String(j.PublishedLineName ?? ''),
        operatorRef: j.OperatorRef != null ? String(j.OperatorRef) : undefined,
        lat,
        lon,
        bearing: j.Bearing != null ? Number(j.Bearing) : undefined,
        speed: j.Velocity != null ? Number(j.Velocity) : undefined,
        timestamp: Date.parse(v.RecordedAtTime || '') || now,
        stopCode: j.MonitoredCall?.StopPointRef ? String(j.MonitoredCall.StopPointRef) : undefined,
      });
    }
    cache = { at: Date.now(), vehicles, error: null };
  } catch (e) {
    cache = { ...cache, error: String(e.message ?? e) };
  }
}

function ensureMotRefresh() {
  if (motInflight) return motInflight;
  motInflight = refreshMotVehicles().finally(() => {
    motInflight = null;
  });
  return motInflight;
}

/**
 * AllActiveTripsFilter — vehicle positions for the whole country.
 * Warm cache + stale-while-revalidate so map polls stay snappy.
 */
export async function fetchActiveVehicles({ bbox, routeId } = {}) {
  if (!MOT_KEY) {
    return fetchHasadnaVehicles({ bbox, routeId });
  }

  const now = Date.now();
  const age = cache.at ? now - cache.at : Number.POSITIVE_INFINITY;
  const hasData = cache.vehicles.length > 0;

  if (hasData && age < MOT_CACHE_TTL_MS) {
    return motResponse(bbox, routeId);
  }

  if (hasData) {
    void ensureMotRefresh();
    return motResponse(bbox, routeId);
  }

  await ensureMotRefresh();
  return motResponse(bbox, routeId);
}

/**
 * Stop monitoring for one or more stop codes (GTFS stop_code).
 */
export async function fetchStopMonitoring(stopCodes, previewMinutes = 90) {
  if (!MOT_KEY) {
    return { configured: false, visits: [], error: 'MOT_KEY not set' };
  }
  const codes = (Array.isArray(stopCodes) ? stopCodes : [stopCodes]).filter(Boolean).slice(0, 10);
  if (codes.length === 0) return { configured: true, visits: [], error: null };

  const url = new URL(MOT_SIRI_URL);
  url.searchParams.set('Key', MOT_KEY);
  url.searchParams.set('MonitoringRef', codes.join(','));
  url.searchParams.set('StopVisitDetailLevel', 'normal');
  url.searchParams.set('PreviewInterval', `PT${previewMinutes}M`);

  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'BetterMoveIt/1.0' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`SIRI HTTP ${res.status}`);
    const json = await res.json();
    const raw =
      json?.Siri?.ServiceDelivery?.StopMonitoringDelivery?.[0]?.MonitoredStopVisit ?? [];
    const visits = raw.map((v) => {
      const j = v.MonitoredVehicleJourney;
      const call = j?.MonitoredCall;
      const lat = j?.VehicleLocation?.Latitude != null ? Number(j.VehicleLocation.Latitude) : NaN;
      const lon = j?.VehicleLocation?.Longitude != null ? Number(j.VehicleLocation.Longitude) : NaN;
      // Moovit G/Y/R colors require a vehicle GPS signal behind the ETA.
      const hasVehicleLocation = Number.isFinite(lat) && Number.isFinite(lon);
      const hasExpected = Boolean(call?.ExpectedArrivalTime);
      const recordedAt = Date.parse(v.RecordedAtTime || '') || null;
      return {
        stopCode: String(v.MonitoringRef ?? call?.StopPointRef ?? ''),
        lineName: String(j?.PublishedLineName ?? ''),
        routeId: String(j?.LineRef ?? ''),
        vehicleId: j?.VehicleRef ? String(j.VehicleRef) : undefined,
        aimed: call?.AimedArrivalTime || null,
        expected: call?.ExpectedArrivalTime || call?.AimedArrivalTime || null,
        hasVehicleLocation,
        lat: hasVehicleLocation ? lat : undefined,
        lon: hasVehicleLocation ? lon : undefined,
        recordedAt: Number.isFinite(recordedAt) ? recordedAt : null,
        /** GPS-backed prediction (confidence tiers applied by arrivalAccuracy). */
        live: hasExpected && hasVehicleLocation,
      };
    });
    return { configured: true, visits, error: null };
  } catch (e) {
    return { configured: true, visits: [], error: String(e.message ?? e) };
  }
}

function filterVehicles(vehicles, bbox, routeId) {
  let out = vehicles;
  if (routeId) out = out.filter((v) => v.routeId === String(routeId));
  if (bbox && bbox.length === 4) {
    const [south, west, north, east] = bbox.map(Number);
    out = out.filter((v) => v.lat >= south && v.lat <= north && v.lon >= west && v.lon <= east);
  }
  return out;
}
