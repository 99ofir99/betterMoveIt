/**
 * Full line shapes for a journey's bus legs, so live buses can be snapped onto
 * the line and the part of the line before the boarding stop can be drawn.
 */

import { useEffect, useState } from 'react';
import { api } from './api';
import type { Journey, TransitLeg } from '../types';
import { isLiveTrackableRoute, liveKeysForRoute } from './prioritizeVehicles';
import { pickShapeForLeg, shapeBefore, type VehicleTrack } from './snapVehicles';

export interface LegShape {
  legIndex: number;
  /** Track for snapping: the whole shape of the direction this ride uses. */
  track: VehicleTrack;
  /** Shape from the line's first stop up to the boarding stop, [lat, lon][]. */
  approach: [number, number][];
}

/** Session cache: route index → its direction shapes. */
const shapeCache = new Map<number, Promise<[number, number][][]>>();

function lineShapes(routeIndex: number): Promise<[number, number][][]> {
  let p = shapeCache.get(routeIndex);
  if (!p) {
    p = (async () => {
      const id = String(routeIndex);
      const first = await api.lineDetail(id);
      const shapes: [number, number][][] = [];
      if (first.geometry && first.geometry.length >= 2) shapes.push(first.geometry);
      for (const d of first.directions ?? []) {
        if (d.direction === first.direction) continue;
        try {
          const other = await api.lineDetail(id, { direction: d.direction });
          if (other.geometry && other.geometry.length >= 2) shapes.push(other.geometry);
        } catch {
          /* one direction is enough */
        }
      }
      return shapes;
    })();
    p.catch(() => shapeCache.delete(routeIndex));
    shapeCache.set(routeIndex, p);
  }
  return p;
}

function legKey(journey: Journey | null): string {
  if (!journey) return '';
  return journey.legs
    .map((l) => (l.mode === 'transit' ? `${l.route.index}@${l.from.lat},${l.from.lon}>${l.to.lat},${l.to.lon}` : '-'))
    .join('|');
}

export function useLegShapes(journey: Journey | null | undefined): LegShape[] {
  const [shapes, setShapes] = useState<LegShape[]>([]);
  const key = legKey(journey ?? null);

  useEffect(() => {
    if (!journey) {
      setShapes([]);
      return;
    }
    let cancelled = false;
    const legs = journey.legs
      .map((leg, legIndex) => ({ leg, legIndex }))
      .filter(
        (x): x is { leg: TransitLeg; legIndex: number } =>
          x.leg.mode === 'transit' && isLiveTrackableRoute(x.leg.route),
      );
    // Until the full shape arrives, snap onto the ridden slice itself.
    const fallback = (leg: TransitLeg, legIndex: number): LegShape | null =>
      leg.geometry && leg.geometry.length >= 2
        ? {
            legIndex,
            track: { keys: liveKeysForRoute(leg.route), coords: leg.geometry, exclusive: false },
            approach: [],
          }
        : null;
    setShapes(legs.map(({ leg, legIndex }) => fallback(leg, legIndex)).filter((s): s is LegShape => !!s));

    void Promise.all(
      legs.map(async ({ leg, legIndex }): Promise<LegShape | null> => {
        try {
          const all = await lineShapes(leg.route.index);
          const coords = pickShapeForLeg(all, leg.from, leg.to);
          if (!coords) return fallback(leg, legIndex);
          return {
            legIndex,
            track: { keys: liveKeysForRoute(leg.route), coords, exclusive: true },
            approach: shapeBefore(coords, leg.from),
          };
        } catch {
          return fallback(leg, legIndex);
        }
      }),
    ).then((rows) => {
      if (!cancelled) setShapes(rows.filter((s): s is LegShape => !!s));
    });
    return () => {
      cancelled = true;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  return shapes;
}
