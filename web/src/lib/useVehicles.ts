/** Poll live vehicle positions when the map wants them. */

import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import type { VehiclePosition } from '../types';

/**
 * Client poll. The feed itself changes once a minute (one MOT snapshot a minute):
 * every 5 s was mobile data and server CPU for positions that had not changed.
 */
const POLL_MS = 15_000;
/** One poll may not hang longer than this; the next one starts after it. */
const POLL_TIMEOUT_MS = 20_000;
/** Snap the bbox to a ~5 km grid so GPS jitter doesn't restart the poll. */
const BBOX_GRID = 0.05;

function snap(v: number | undefined): number | undefined {
  return v == null ? v : Math.round(v / BBOX_GRID) * BBOX_GRID;
}

/**
 * `keys`: the lines to track (prioritizeVehicles keys). Sent to the server so it
 * answers with those buses only instead of every bus in the box.
 *
 * Polls never overlap: the next one starts POLL_MS after the previous answer, and
 * turning tracking off aborts the one in flight. Before (2026-12-01) a slow answer
 * (10-25 s for ~600 KB of every bus around) let polls pile up every 5 s; turned off
 * they kept running in the background and filled the browser's connections, so
 * turning Live location back on waited behind them and found nothing.
 */
export function useVehicles(
  enabled: boolean,
  bbox?: [number, number, number, number] | null,
  routeId?: string | null,
  keys?: string[],
) {
  const [vehicles, setVehicles] = useState<VehiclePosition[]>([]);
  const [configured, setConfigured] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  /**
   * True only until the first response after enabling. Later restarts (bbox
   * moved) keep showing the last answer, so the UI never flips back to
   * "Finding buses…" between polls.
   */
  const [loading, setLoading] = useState(false);
  const hasAnswerRef = useRef(false);
  const b0 = snap(bbox?.[0]);
  const b1 = snap(bbox?.[1]);
  const b2 = snap(bbox?.[2]);
  const b3 = snap(bbox?.[3]);
  const keyList = keys?.length ? [...new Set(keys)].sort().join('\n') : '';

  useEffect(() => {
    if (!enabled) {
      setVehicles([]);
      setLoading(false);
      hasAnswerRef.current = false;
      return;
    }
    let cancelled = false;
    let timer = 0;
    let ctrl: AbortController | null = null;
    if (!hasAnswerRef.current) setLoading(true);
    const snapped: [number, number, number, number] | undefined =
      b0 != null && b1 != null && b2 != null && b3 != null ? [b0, b1, b2, b3] : undefined;
    const keyArr = keyList ? keyList.split('\n') : undefined;
    const load = async () => {
      ctrl = new AbortController();
      const c = ctrl;
      const kill = window.setTimeout(() => c.abort(), POLL_TIMEOUT_MS);
      try {
        const r = await api.vehicles(
          { bbox: snapped, routeId: routeId ?? undefined, keys: keyArr },
          c.signal,
        );
        if (cancelled) return;
        setConfigured(r.configured);
        setVehicles(r.vehicles);
        setUpdatedAt(r.updatedAt);
        setError(r.error);
      } catch (e) {
        if (!cancelled) setError(String((e as Error).message ?? e));
      } finally {
        window.clearTimeout(kill);
        if (!cancelled) {
          hasAnswerRef.current = true;
          setLoading(false);
          timer = window.setTimeout(() => void load(), POLL_MS);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      ctrl?.abort();
    };
  }, [enabled, b0, b1, b2, b3, routeId, keyList]);

  return { vehicles, configured, error, updatedAt, loading };
}
