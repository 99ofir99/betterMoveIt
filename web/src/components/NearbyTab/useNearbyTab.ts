/**
 * Nearby / Stations board data — GPS-stable fetch + coverage check.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { friendlyError } from '../../lib/friendlyError';
import { api } from '../../lib/api';
import type { LatLon, NearbyStopBoard } from '../../types';
import { readNearbyBoard, saveNearbyBoard, usableNearbyBoard } from '../../lib/nearbyBoardCache';

/** ~100m — ignore GPS jitter so watchPosition doesn't refetch every tick. */
const FETCH_DELTA = 0.0009;

function outsideCoverage(
  point: LatLon,
  bbox: { minLat: number; maxLat: number; minLon: number; maxLon: number } | undefined,
): boolean {
  if (!bbox) return false;
  return (
    point.lat < bbox.minLat ||
    point.lat > bbox.maxLat ||
    point.lon < bbox.minLon ||
    point.lon > bbox.maxLon
  );
}

export function useNearbyTab(center: LatLon, locating: boolean) {
  // Show the last board made around here at once; the fetch below refreshes it
  // in the background instead of blanking the list behind a loader.
  const [stops, setStops] = useState<NearbyStopBoard[]>(
    () => usableNearbyBoard(readNearbyBoard(), center) ?? [],
  );
  const [loading, setLoading] = useState(() => stops.length === 0);
  const shownRef = useRef(stops.length > 0);
  const [error, setError] = useState<string | null>(null);
  const [outOfCoverage, setOutOfCoverage] = useState(false);
  /** Stable origin for board fetch — advances on ~100m move or explicit Locate. */
  const [fetchCenter, setFetchCenter] = useState<LatLon>(center);
  const [locateTick, setLocateTick] = useState(0);
  const wasLocatingRef = useRef(false);

  const load = useCallback(async (lat: number, lon: number, signal?: AbortSignal) => {
    // A cached board for this spot is shown while the fresh one loads.
    const cached = usableNearbyBoard(readNearbyBoard(), { lat, lon });
    if (cached) {
      setStops(cached);
      shownRef.current = true;
    }
    setLoading(!cached);
    setError(null);
    try {
      const r = await api.nearbyBoard(lat, lon, 1200, signal);
      setStops(r.stops);
      shownRef.current = r.stops.length > 0;
      saveNearbyBoard({ origin: { lat, lon }, stops: r.stops, savedAt: Date.now() });
      if (r.stops.length === 0) {
        try {
          const health = await api.health(signal);
          const bbox = health.bbox && !Array.isArray(health.bbox) ? health.bbox : undefined;
          setOutOfCoverage(outsideCoverage({ lat, lon }, bbox));
        } catch {
          setOutOfCoverage(false);
        }
      } else {
        setOutOfCoverage(false);
      }
    } catch (e) {
      // Keep a shown (cached) list rather than replacing it with an error.
      if (!(e instanceof DOMException && e.name === 'AbortError') && !shownRef.current) {
        setError(friendlyError("Couldn't load nearby stops. Try again in a moment."));
      }
    } finally {
      // A cancelled load is replaced by a newer one: leave "loading" to it, or the list
      // says "0 stops in this area" while the real answer is still on its way.
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    setFetchCenter((prev) => {
      if (
        Math.abs(prev.lat - center.lat) >= FETCH_DELTA ||
        Math.abs(prev.lon - center.lon) >= FETCH_DELTA
      ) {
        return { lat: center.lat, lon: center.lon };
      }
      return prev;
    });
  }, [center.lat, center.lon]);

  useEffect(() => {
    if (wasLocatingRef.current && !locating) {
      setFetchCenter({ lat: center.lat, lon: center.lon });
      setLocateTick((n) => n + 1);
    }
    wasLocatingRef.current = locating;
  }, [locating, center.lat, center.lon]);

  // Back online after a failed load: fetch again instead of leaving the error up.
  useEffect(() => {
    const retry = () => setLocateTick((n) => n + 1);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    void load(fetchCenter.lat, fetchCenter.lon, ctrl.signal);
    return () => ctrl.abort();
  }, [fetchCenter.lat, fetchCenter.lon, locateTick, load]);

  return { stops, loading, error, outOfCoverage };
}
