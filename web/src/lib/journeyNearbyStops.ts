import type { Journey, Stop } from '../types';

/**
 * Stops to pin on the map while one itinerary is shown.
 *
 * Moovit hides the generic "stops around you" dots on a route; we keep only
 * the ones that matter for the first ride: its boarding stop, plus any nearby
 * stop that the same line also calls at (another place to catch it).
 * No transit leg (walk-only) → no stop dots at all.
 */
export function journeyNearbyStops(journey: Journey | null, nearby: Stop[]): Stop[] {
  if (!journey) return nearby;
  const first = journey.legs.find((l) => l.mode === 'transit');
  if (!first || first.mode !== 'transit') return [];

  const boardId = first.from.stopId;
  const lineStopIds = new Set<string>();
  if (boardId) lineStopIds.add(boardId);
  for (const s of first.intermediateStops ?? []) if (s.id) lineStopIds.add(s.id);

  const out = nearby.filter((s) => lineStopIds.has(s.id));
  if (boardId && !out.some((s) => s.id === boardId)) {
    out.unshift({ id: boardId, name: first.fromName, lat: first.from.lat, lon: first.from.lon });
  }
  return out;
}
