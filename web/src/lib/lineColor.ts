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

export function isBusType(typeName: string | undefined, type?: number): boolean {
  const tn = (typeName || '').toLowerCase();
  return tn === 'bus' || tn === '' || tn === 'trolleybus' || type === 3;
}

export type LineColorRef = OperatorRef & {
  color?: string | null;
  typeName?: string;
  /** GTFS route_type; 3 = bus even if typeName was saved in another form. */
  type?: number;
};

/** Colour for chips, map polylines, and trip chrome for this line. */
export function lineDisplayColor(route: LineColorRef | null | undefined): string {
  if (!route) return DEFAULT_BUS_LINE;
  if (isBusType(route.typeName, route.type)) {
    return operatorColor(route) ?? DEFAULT_BUS_LINE;
  }
  return routeColor(route.color, route.typeName || 'bus');
}

/**
 * Bottom-strip colour for a bus line badge (`LineBadge accentColor`).
 * Same answer as the map / trip chrome (`lineDisplayColor`), so a line has one
 * colour everywhere. Undefined for non-bus lines, whose badges are mode-styled.
 */
export function busBadgeColor(route: LineColorRef | null | undefined): string | undefined {
  if (!route || !isBusType(route.typeName, route.type)) return undefined;
  return lineDisplayColor(route);
}
