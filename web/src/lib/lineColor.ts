/**
 * Display colour for a transit line.
 *
 * Israeli GTFS often leaves route_color empty or fills a generic palette
 * (#FF9933 orange, #33CC33 green, #9933FF purple) shared across operators —
 * not company brands. For buses we use the operator colour instead so Dan,
 * Egged, Kavim, Metropoline, etc. stay distinct (same map as lib/operatorColor).
 */

import { routeColor } from './format';
import { operatorColor, type OperatorRef } from './operatorColor';

/** Default bus colour — first-commit Moovit teal (`--teal` / `--teal-route`). */
export const DEFAULT_BUS_LINE = '#12b5a8';

export function isBusType(typeName: string | undefined): boolean {
  const tn = (typeName || '').toLowerCase();
  return tn === 'bus' || tn === '' || tn === 'trolleybus';
}

export type LineColorRef = OperatorRef & {
  color?: string | null;
  typeName?: string;
};

/** Colour for chips, map polylines, and trip chrome for this line. */
export function lineDisplayColor(route: LineColorRef | null | undefined): string {
  if (!route) return DEFAULT_BUS_LINE;
  if (isBusType(route.typeName)) {
    return operatorColor(route) ?? DEFAULT_BUS_LINE;
  }
  return routeColor(route.color, route.typeName || 'bus');
}
