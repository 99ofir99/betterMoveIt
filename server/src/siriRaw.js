/**
 * Raw MOT SIRI snapshots as Hasadna's requester stores them, one file a minute
 * (https://open-bus-siri-requester.hasadna.org.il/YYYY/MM/DD/HH/MM.br, brotli JSON).
 *
 * This is the Ministry of Transport's own SIRI-SM answer, saved about a minute after
 * it was fetched. The Stride API (hasadna.js) is built from these same files by a
 * later ETL, which falls 5-12 minutes behind on busy weekdays; these files do not.
 * Measured on 2026-11-29/30: every snapshot written within a minute, median GPS age
 * 30-40 s, ~8,000 buses at weekday peak.
 *
 * The answer has everything liveTrips.js needs: LineRef (GTFS route_id),
 * OriginAimedDepartureTime (the ride's scheduled start) and MonitoredCall.DistanceFromStop,
 * which in MOT's feed is metres from the start of the journey (it matched our own
 * projection to ~50 m median on 6,350 buses), i.e. Stride's distance_from_journey_start.
 */

import { promisify } from 'node:util';
import zlib from 'node:zlib';

const brotliDecompress = promisify(zlib.brotliDecompress);

const RAW_BASE = (
  process.env.SIRI_RAW_URL ||
  // A Stride mock (HASADNA_VEHICLE_URL) means a demo/test: don't mix in real buses.
  (process.env.HASADNA_VEHICLE_URL ? '' : 'https://open-bus-siri-requester.hasadna.org.il')
).replace(/\/+$/, '');
const RAW_ENABLED = Boolean(RAW_BASE) && process.env.SIRI_RAW !== '0';
const TIMEOUT_MS = Number(process.env.SIRI_RAW_TIMEOUT_MS || 10_000);

export function siriRawEnabled() {
  return RAW_ENABLED;
}

/** "2026/11/30/18/27" (UTC minute) → epoch ms. */
export function rawSnapshotTime(id) {
  const m = String(id ?? '').match(/^(\d{4})\/(\d{2})\/(\d{2})\/(\d{2})\/(\d{2})$/);
  if (!m) return NaN;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
}

async function get(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'BetterMoveIt/1.0' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`SIRI raw HTTP ${res.status}`);
  return res;
}

/** Id of the newest snapshot the requester has written. */
export async function latestRawSnapshotId() {
  const res = await get(`${RAW_BASE}/daemon_status.json`);
  const json = await res.json();
  const id = json?.last_snapshot_id;
  if (!Number.isFinite(rawSnapshotTime(id))) throw new Error('SIRI raw: bad daemon status');
  return String(id);
}

/** MonitoredStopVisit[] of one snapshot. */
export async function fetchRawSnapshot(id) {
  const res = await get(`${RAW_BASE}/${id}.br`);
  const buf = Buffer.from(await res.arrayBuffer());
  const json = JSON.parse((await brotliDecompress(buf)).toString('utf8'));
  return json?.Siri?.ServiceDelivery?.StopMonitoringDelivery?.[0]?.MonitoredStopVisit ?? [];
}

/**
 * One MonitoredStopVisit → the same vehicle shape hasadna.js produces from Stride rows
 * (VehicleRef there is siri_ride__vehicle_ref, so ids match across the two sources).
 * @param {any} visit
 * @param {(lineRef: string) => string | undefined} lineName
 */
export function vehicleFromVisit(visit, lineName) {
  const j = visit?.MonitoredVehicleJourney;
  const loc = j?.VehicleLocation;
  if (!loc) return null;
  const lat = Number(loc.Latitude);
  const lon = Number(loc.Longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) return null;
  const timestamp = Date.parse(visit.RecordedAtTime || '');
  if (!Number.isFinite(timestamp)) return null;
  const routeId = String(j.LineRef ?? '');
  const v = {
    vehicleId: String(j.VehicleRef ?? `${routeId}-${lat}-${lon}`),
    routeId,
    lineName: lineName(routeId),
    operatorRef: j.OperatorRef != null ? String(j.OperatorRef) : undefined,
    lat,
    lon,
    bearing: j.Bearing != null && j.Bearing !== '' ? Number(j.Bearing) : undefined,
    speed: j.Velocity != null && j.Velocity !== '' ? Number(j.Velocity) : undefined,
    timestamp,
  };
  const startAt = Date.parse(j.OriginAimedDepartureTime || '');
  if (Number.isFinite(startAt)) {
    v.startAt = startAt;
    const dist = Number(j.MonitoredCall?.DistanceFromStop);
    if (j.MonitoredCall?.DistanceFromStop != null && Number.isFinite(dist)) v.distM = dist;
  }
  return v;
}
