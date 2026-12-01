/**
 * The "smart" place lookups, run from the browser so they never wait on our server
 * (riko's free plan has 0.15 CPU; a route plan can hold its replies for seconds):
 * - a house number ("שדרות עמק איילון 83, שוהם") → Esri's address points;
 * - "name + place" ("ג'ירף צומת סביון") → Esri finds the place, then Photon and Esri
 *   look for the name around it.
 * Esri's world geocoder needs no key and allows browser requests.
 */
import type { SearchResult } from '../types';
import { photonSearchDirect, mergePlaces } from './photonDirect';
import { matchesAllWords, nameNearPlaceSearch, normalizePlaceQuery, type Anchor } from './placeQuery';

const ESRI =
  'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates';
const TIMEOUT_MS = 6000;

interface EsriCandidate {
  address?: string;
  score?: number;
  location?: { x?: number; y?: number };
  attributes?: { Addr_type?: string; Match_addr?: string };
}

async function esri(
  text: string,
  opts: { max: number; lat?: number; lon?: number },
  signal?: AbortSignal
): Promise<EsriCandidate[]> {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    let url =
      `${ESRI}?SingleLine=${encodeURIComponent(text)}&f=json&countryCode=ISR&langCode=HE` +
      `&maxLocations=${opts.max}&outFields=Addr_type,Match_addr`;
    if (opts.lat != null && opts.lon != null) url += `&location=${opts.lon},${opts.lat}`;
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return [];
    return ((await res.json()) as { candidates?: EsriCandidate[] }).candidates ?? [];
  } catch (e) {
    if (signal?.aborted) throw e;
    return [];
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

const toPlace = (c: EsriCandidate, name: string) => ({
  kind: 'place' as const,
  name,
  lat: Number(c.location?.y),
  lon: Number(c.location?.x),
});
const valid = (r: { name: string; lat: number; lon: number }) =>
  Boolean(r.name) && Number.isFinite(r.lat) && Number.isFinite(r.lon);

export interface SmartPlaces {
  /** Exact house-number addresses: always first. */
  addresses: SearchResult[];
  /** "name near place" hits: first only when nothing matched the whole query. */
  near: SearchResult[];
}

export async function smartPlaceSearch(
  rawQ: string,
  bias?: { lat: number; lon: number } | null,
  signal?: AbortSignal
): Promise<SmartPlaces> {
  const q = normalizePlaceQuery(rawQ);
  if (q.length < 2) return { addresses: [], near: [] };
  if (/\d/.test(q)) {
    const cands = await esri(q, { max: 3, lat: bias?.lat, lon: bias?.lon }, signal);
    const addresses = cands
      .filter(
        (c) =>
          (c.score ?? 0) >= 90 &&
          (c.attributes?.Addr_type === 'PointAddress' || c.attributes?.Addr_type === 'StreetAddress') &&
          /\d/.test(c.address ?? '')
      )
      .map((c) => toPlace(c, c.attributes?.Match_addr || c.address || ''))
      .filter(valid);
    return { addresses, near: [] };
  }
  const near = await nameNearPlaceSearch(q, {
    anchor: async (place): Promise<Anchor | null> => {
      const c = (await esri(place, { max: 1, lat: bias?.lat, lon: bias?.lon }, signal))[0];
      return c ? { lat: Number(c.location?.y), lon: Number(c.location?.x), score: c.score ?? 0 } : null;
    },
    near: async (name, lat, lon) => {
      const [photon, pois] = await Promise.all([
        photonSearchDirect(name, { lat, lon }, signal, 12),
        esri(name, { max: 5, lat, lon }, signal),
      ]);
      return [
        ...photon.map((p) => ({ kind: 'place' as const, name: p.name, lat: p.lat!, lon: p.lon! })),
        ...pois.filter((c) => c.attributes?.Addr_type === 'POI').map((c) => toPlace(c, c.address ?? '')),
      ].filter(valid);
    },
  });
  return { addresses: [], near };
}

/**
 * One ordered list from the three place sources: house-number addresses first, then
 * (only when no plain result matched the whole query) the name-near-place hits, then
 * our server's results, then Photon's. Near-duplicates are dropped.
 */
export function combinePlaces(
  q: string,
  sources: { smart: SmartPlaces; server: SearchResult[]; photon: SearchResult[] }
): SearchResult[] {
  const plain = [...sources.server, ...sources.photon];
  const whole = plain.some((r) => matchesAllWords(r.name, q));
  // The server may already have put its own name-near-place hits first; they carry " · ".
  const serverFirst = whole ? sources.server.filter((r) => !r.name.includes(' · ')) : sources.server;
  let out = mergePlaces([], sources.smart.addresses);
  if (!whole) out = mergePlaces(out, sources.smart.near);
  out = mergePlaces(out, serverFirst);
  out = mergePlaces(out, sources.photon);
  if (whole) out = mergePlaces(out, sources.smart.near);
  return out;
}
