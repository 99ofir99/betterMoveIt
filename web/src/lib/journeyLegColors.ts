/**
 * Map colour for each ride of a journey.
 *
 * A bus ride is drawn in its operator's colour (lib/lineColor), so the map
 * matches the badge strip. When two rides would get the same colour (e.g. two
 * Metropoline buses with a transfer), the later one gets a clearly lighter or
 * darker shade of it, so each line can be told apart on the map.
 */

import { lineDisplayColor } from './lineColor';
import type { Journey } from '../types';

export { DEFAULT_BUS_LINE } from './lineColor';

function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** amount > 0 mixes toward white, < 0 toward black. */
export function shade(hex: string, amount: number): string {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  const target = amount > 0 ? 255 : 0;
  const a = Math.abs(amount);
  return (
    '#' +
    rgb
      .map((c) => Math.round(c + (target - c) * a))
      .map((c) => c.toString(16).padStart(2, '0'))
      .join('')
  );
}

/** Shades tried, in order, for a ride whose colour an earlier ride already took. */
const REPEAT_SHADES = [0.55, -0.45, 0.3, -0.25];

/** Colour per leg index; walk legs are undefined. */
export function journeyLegColors(legs: Journey['legs']): Array<string | undefined> {
  const used = new Set<string>();
  return legs.map((leg) => {
    if (leg.mode !== 'transit') return undefined;
    const base = lineDisplayColor(leg.route);
    let color = base;
    for (let i = 0; used.has(color.toLowerCase()) && i < REPEAT_SHADES.length; i++) {
      color = shade(base, REPEAT_SHADES[i]!);
    }
    used.add(color.toLowerCase());
    return color;
  });
}
