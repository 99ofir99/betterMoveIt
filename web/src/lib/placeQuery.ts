/**
 * Pure helpers for place queries (mirrors server/src/placeSplit.js).
 * "ג'ירף צומת סביון" = a restaurant name + the junction it is at. No geocoder finds
 * that as one string, so the query is split into a name and a place.
 */

/** Hebrew geresh/gershayim (iPhone keyboard) → ASCII ' and ", which OSM names use. */
export function normalizePlaceQuery(q: string): string {
  return String(q ?? '')
    .replace(/[׳’‘`´]/g, "'")
    .replace(/[״“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every "name | place" split, longest place first (2..6 words only). */
export function nameAndPlaceSplits(q: string): { name: string; place: string }[] {
  const words = normalizePlaceQuery(q).replace(/,/g, ' ').split(' ').filter(Boolean);
  if (words.length < 2 || words.length > 6) return [];
  const out: { name: string; place: string }[] = [];
  for (let i = 1; i < words.length; i++) {
    out.push({ name: words.slice(0, i).join(' '), place: words.slice(i).join(' ') });
  }
  return out;
}

export function metresBetween(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const toRad = Math.PI / 180;
  const x = (bLon - aLon) * toRad * Math.cos(((aLat + bLat) / 2) * toRad);
  const y = (bLat - aLat) * toRad;
  return Math.sqrt(x * x + y * y) * 6371000;
}

export const foldPlace = (s: string) => normalizePlaceQuery(s).toLowerCase().replace(/['"]/g, '');

/** True when `name` contains every word of `q` (the query matched as a whole). */
export function matchesAllWords(name: string, q: string): boolean {
  const n = foldPlace(name);
  return foldPlace(q)
    .replace(/,/g, ' ')
    .split(' ')
    .filter(Boolean)
    .every((w) => n.includes(w));
}

export interface Anchor {
  lat: number;
  lon: number;
  score: number;
}
interface PlaceHit {
  kind: 'place';
  name: string;
  lat: number;
  lon: number;
}

/**
 * Find the place part first (the anchor), then the name around it. Returns the hits
 * within `radiusM` of the anchor, nearest first, labelled "name · place".
 */
export async function nameNearPlaceSearch(
  q: string,
  sources: {
    anchor: (place: string) => Promise<Anchor | null>;
    near: (name: string, lat: number, lon: number) => Promise<PlaceHit[]>;
  },
  radiusM = 2500
): Promise<PlaceHit[]> {
  const splits = nameAndPlaceSplits(q);
  if (!splits.length) return [];
  const anchors = await Promise.all(splits.map((s) => sources.anchor(s.place).catch(() => null)));
  const pick = anchors.findIndex((a) => a != null && a.score >= 95);
  if (pick < 0) return [];
  const { name, place } = splits[pick]!;
  const a = anchors[pick]!;
  const found = await sources.near(name, a.lat, a.lon).catch(() => [] as PlaceHit[]);
  const want = foldPlace(name);
  return found
    .filter((r) => foldPlace(r.name).includes(want))
    .map((r) => ({ r, dist: metresBetween(a.lat, a.lon, r.lat, r.lon) }))
    .filter((x) => x.dist <= radiusM)
    .sort((x, y) => x.dist - y.dist)
    .slice(0, 3)
    .map(({ r }) => ({
      ...r,
      name: foldPlace(r.name).includes(foldPlace(place)) ? r.name : `${r.name} · ${place}`,
    }));
}
