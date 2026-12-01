/**
 * Place search straight from the browser to Photon (komoot, OSM data, open CORS).
 * Runs next to our server's /api/geocode so places still appear when our server is
 * asleep, restarting or slow: whichever answers first is shown, the other joins.
 */
import type { SearchResult } from '../types';

interface PhotonProps {
  name?: string;
  street?: string;
  housenumber?: string;
  city?: string;
  locality?: string;
  district?: string;
  county?: string;
  countrycode?: string;
}

/** "name, street number, city" — the same shape the server's labels use. */
export function photonLabel(p: PhotonProps = {}): string {
  const street = p.street ? (p.housenumber ? `${p.street} ${p.housenumber}` : p.street) : null;
  const parts = [p.name, street, p.city || p.locality || p.district || p.county];
  const out: string[] = [];
  for (const x of parts) if (x && !out.includes(x)) out.push(x);
  return out.slice(0, 3).join(', ');
}

export function photonResults(json: unknown): SearchResult[] {
  const features =
    (json as { features?: { properties?: PhotonProps; geometry?: { coordinates?: number[] } }[] })?.features ?? [];
  const out: SearchResult[] = [];
  for (const f of features) {
    const cc = f.properties?.countrycode;
    if (cc && cc !== 'IL' && cc !== 'PS') continue;
    const [lon, lat] = f.geometry?.coordinates ?? [];
    const name = photonLabel(f.properties);
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    out.push({ kind: 'place', name, lat: Number(lat), lon: Number(lon) });
    if (out.length >= 5) break;
  }
  return out;
}

const TIMEOUT_MS = 8000;

/** Never throws: [] on any failure or after TIMEOUT_MS. Rethrows only a caller abort. */
export async function photonSearchDirect(
  q: string,
  bias?: { lat: number; lon: number } | null,
  signal?: AbortSignal
): Promise<SearchResult[]> {
  // iPhone's Hebrew keyboard types ׳ (geresh); OSM names use ' ("ג'ירף").
  q = q.replace(/[\u05F3\u2019\u2018]/g, "'").replace(/[\u05F4\u201C\u201D]/g, '"');
  if (q.trim().length < 2) return [];
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    // bbox = Israel and the West Bank; Photon has no country filter.
    let url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8&bbox=34.2,29.4,35.95,33.4`;
    if (bias) url += `&lat=${bias.lat}&lon=${bias.lon}`;
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return [];
    return photonResults(await res.json());
  } catch (e) {
    if (signal?.aborted) throw e;
    return [];
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Add `extra` places after `base`, skipping ones within ~50 m of a place already
 * listed (two geocoders often return the same street a few metres apart).
 */
export function mergePlaces(base: SearchResult[], extra: SearchResult[], max = 8): SearchResult[] {
  const out = [...base];
  for (const p of extra) {
    if (p.lat == null || p.lon == null) continue;
    const dup = out.some(
      (o) =>
        o.lat != null &&
        o.lon != null &&
        Math.abs(o.lat - p.lat!) < 0.0005 &&
        Math.abs(o.lon - p.lon!) < 0.0005
    );
    if (!dup) out.push(p);
  }
  return out.slice(0, max);
}
