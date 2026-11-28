/**
 * Bus operator → colour of the line badge's bottom strip.
 *
 * MOT GTFS gives every route an agency_id (agency.txt). Each operator gets its
 * own strip colour, picked close to the colour its buses / logo use, so a
 * glance at the badge tells Dan from Egged from Metropoline.
 * Unknown operators keep the default teal strip.
 */

interface OperatorStyle {
  /** Strip colour (hex). */
  color: string;
  /** Hebrew name fragments, for data that only kept the agency name (old favourites). */
  names: readonly string[];
}

/** Keyed by MOT agency_id (== SIRI OperatorRef). */
const OPERATORS: Record<string, OperatorStyle> = {
  '3': { color: '#16924c', names: ['אגד'] }, // Egged — dark green
  '135': { color: '#2e8b57', names: ['דרך אגד'] }, // Derech Egged (Otef Jerusalem) — sea green
  '5': { color: '#3ccf4e', names: ['דן'] }, // Dan — bright green (as in Moovit)
  '31': { color: '#7ddc6a', names: ['דן בדרום'] }, // Dan BaDarom — light green
  '32': { color: '#5cc96a', names: ['דן באר שבע'] }, // Dan Be'er Sheva — green
  '39': { color: '#a5e06b', names: ['דן נתיבים'] }, // Dan Netivim — pale green
  '15': { color: '#f7931e', names: ['מטרופולין'] }, // Metropoline — orange (as in Moovit)
  '18': { color: '#9b59d0', names: ['קווים'] }, // Kavim — purple (as in Moovit)
  '25': { color: '#1e88e5', names: ['אלקטרה אפיקים'] }, // Electra Afikim — blue
  '4': { color: '#64b5f6', names: ['אלקטרה אפיקים תחבורה'] }, // Electra Afikim Tachbura — light blue
  '16': { color: '#e53935', names: ['סופרבוס'] }, // Superbus — red
  '14': { color: '#f5c400', names: ['נתיב אקספרס'] }, // Nateev Express — yellow
  '37': { color: '#e0409a', names: ['אקסטרה'] }, // Extra — magenta
  '38': { color: '#f06fb5', names: ['אקסטרה ירושלים'] }, // Extra Jerusalem — pink
  '40': { color: '#3f51b5', names: ['יונייטד טורס'] }, // United Tours — indigo
  '23': { color: '#00acc1', names: ['גלים'] }, // Galim — cyan
  '34': { color: '#ff7043', names: ['תנופה'] }, // Tnufa — coral
  '35': { color: '#c0392b', names: ['בית שמש אקספרס'] }, // Beit Shemesh Express — brick
  '6': { color: '#26a69a', names: ['ש.א.מ'] }, // SAM — sea green
  '7': { color: '#b0a03a', names: ['נסיעות ותיירות'] }, // NTT — olive
  '8': { color: '#5c6bc0', names: ['גי.בי.טורס'] }, // GB Tours — blue-violet
  '10': { color: '#90a4ae', names: ['מועצה אזורית אילות'] }, // Eilot council — grey
  '24': { color: '#a1887f', names: ['מועצה אזורית גולן'] }, // Golan council — taupe
  '33': { color: '#4dd0e1', names: ['כבל אקספרס'] }, // Cable Express — aqua
  '20': { color: '#ec407a', names: ['כרמלית'] }, // Carmelit — rose
  '91': { color: '#ffca28', names: ['מוניות מטרו קו'] }, // Metrokav shared taxis — taxi yellow
  '97': { color: '#ffb300', names: ['אודליה'] }, // Odelia shared taxis — amber
  // East Jerusalem unions — warm brown family
  '42': { color: '#8d6e63', names: ['ירושלים-רמאללה'] },
  '44': { color: '#a0795c', names: ['אבו-תור'] },
  '45': { color: '#b5835a', names: ['אלווסט'] },
  '49': { color: '#9c7a6b', names: ['עיסאוויה'] },
  '50': { color: '#7b5e57', names: ['ירושלים-דרום'] },
  '51': { color: '#a98274', names: ['צור באהר'] },
};

/** Longest Hebrew name first, so "דן בדרום" wins over "דן". */
const BY_NAME: Array<[string, string]> = Object.values(OPERATORS)
  .flatMap((o) => o.names.map((n): [string, string] => [n, o.color]))
  .sort((a, b) => b[0].length - a[0].length);

export interface OperatorRef {
  agencyId?: string | null;
  agency?: string | null;
}

/** Strip colour for a route's operator, or undefined to keep the default. */
export function operatorColor(route: OperatorRef | null | undefined): string | undefined {
  if (!route) return undefined;
  const id = route.agencyId != null ? String(route.agencyId).trim() : '';
  if (id && OPERATORS[id]) return OPERATORS[id]!.color;
  const name = (route.agency || '').trim();
  if (!name) return undefined;
  if (/^\d+$/.test(name)) return OPERATORS[name]?.color;
  for (const [fragment, color] of BY_NAME) {
    if (name.startsWith(fragment)) return color;
  }
  return undefined;
}

/** One colour for a bundle of lines: only when every line has the same operator. */
export function sharedOperatorColor(routes: readonly OperatorRef[]): string | undefined {
  let shared: string | undefined;
  for (const r of routes) {
    const c = operatorColor(r);
    if (!c) return undefined;
    if (shared && c !== shared) return undefined;
    shared = c;
  }
  return shared;
}
