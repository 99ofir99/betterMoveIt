/**
 * "Name + where" place queries, e.g. "ג'ירף צומת סביון" (a restaurant at a junction).
 * No geocoder finds those as one string: the place words are not part of the
 * restaurant's name. So split the query into a name and a place, find the place
 * first (the anchor), then look the name up around it.
 */

/** Hebrew geresh/gershayim (iPhone keyboard) → ASCII ' and ", which OSM names use. */
export function normalizePlaceQuery(q) {
  return String(q ?? '')
    .replace(/[׳’‘`´]/g, "'")
    .replace(/[״“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every "name | place" split, longest place first (2..6 words only). */
export function nameAndPlaceSplits(q) {
  const words = normalizePlaceQuery(q).replace(/,/g, ' ').split(' ').filter(Boolean);
  if (words.length < 2 || words.length > 6) return [];
  const out = [];
  for (let i = 1; i < words.length; i++) {
    out.push({ name: words.slice(0, i).join(' '), place: words.slice(i).join(' ') });
  }
  return out;
}

export function metresBetween(aLat, aLon, bLat, bLon) {
  const toRad = Math.PI / 180;
  const x = (bLon - aLon) * toRad * Math.cos(((aLat + bLat) / 2) * toRad);
  const y = (bLat - aLat) * toRad;
  return Math.sqrt(x * x + y * y) * 6371000;
}

const fold = (s) => normalizePlaceQuery(s).toLowerCase().replace(/['"]/g, '');

/**
 * @param {string} q
 * @param {{
 *   anchor: (place: string) => Promise<{ lat: number, lon: number, score: number, name: string } | null>,
 *   near: (name: string, lat: number, lon: number) => Promise<{ kind: string, name: string, lat: number, lon: number }[]>,
 * }} sources
 * @param {number} radiusM results farther than this from the anchor are dropped
 */
export async function nameNearPlaceSearch(q, sources, radiusM = 2500) {
  const splits = nameAndPlaceSplits(q);
  if (!splits.length) return [];
  const anchors = await Promise.all(splits.map((s) => sources.anchor(s.place).catch(() => null)));
  // The longest place phrase the geocoder knows exactly (score ≥ 95) wins.
  let pick = -1;
  for (let i = 0; i < splits.length; i++) {
    if (anchors[i] && anchors[i].score >= 95) {
      pick = i;
      break;
    }
  }
  if (pick < 0) return [];
  const { name, place } = splits[pick];
  const a = anchors[pick];
  const found = await sources.near(name, a.lat, a.lon).catch(() => []);
  const want = fold(name);
  return found
    .filter((r) => fold(r.name).includes(want))
    .map((r) => ({ ...r, dist: metresBetween(a.lat, a.lon, r.lat, r.lon) }))
    .filter((r) => r.dist <= radiusM)
    .sort((x, y) => x.dist - y.dist)
    .slice(0, 3)
    .map(({ dist, ...r }) => ({ ...r, name: fold(r.name).includes(fold(place)) ? r.name : `${r.name} · ${place}` }));
}

/** True when `name` contains every word of `q` (so the query already matched as a whole). */
export function matchesAllWords(name, q) {
  const n = fold(name);
  return fold(q)
    .replace(/,/g, ' ')
    .split(' ')
    .filter(Boolean)
    .every((w) => n.includes(w));
}
