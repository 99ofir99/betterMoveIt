/**
 * Server-side twin of the client's line-key match (web/src/lib/prioritizeVehicles.ts,
 * vehicleMatchesPreferred). The app sends the keys of the lines it shows
 * (`?k=id:12345|19&k=5|18…`) so /api/vehicles answers with those buses only,
 * not every bus in a 50 km box (~3,000 buses, ~600 KB every 5 s on a phone).
 * Keep the two in step: the client still filters with its own copy.
 */

const ID_PREFIX = 'id:';
const SEP = '|';

const norm = (s) => String(s ?? '').trim().toLowerCase();

function labelMatchesKey(label, key) {
  if (!label || !key) return false;
  if (label === key) return true;
  return (
    label.startsWith(`${key} `) ||
    label.startsWith(`${key}-`) ||
    label.startsWith(`${key}/`) ||
    key.startsWith(`${label} `) ||
    key.startsWith(`${label}-`)
  );
}

/** @param {Iterable<string>} keys */
export function vehicleKeyMatcher(keys) {
  const set = new Set();
  for (const k of keys) {
    const n = norm(k);
    if (n) set.add(n);
  }
  const ids = new Set();
  const plain = [];
  for (const k of set) {
    if (k.startsWith(ID_PREFIX)) {
      const rest = k.slice(ID_PREFIX.length);
      const sep = rest.indexOf(SEP);
      ids.add(sep >= 0 ? rest.slice(0, sep) : rest);
    } else plain.push(k);
  }
  return (v) => {
    const routeId = norm(v.routeId);
    if (routeId && ids.has(routeId)) return true;
    if (v.mode === 'tram') return false;
    const line = norm(v.lineName);
    if (!line) return false;
    const op = norm(v.operatorRef);
    if (op && set.has(`${op}${SEP}${line}`)) return true;
    for (const key of plain) {
      const sep = key.indexOf(SEP);
      if (sep >= 0) {
        if (!op && labelMatchesKey(line, key.slice(sep + 1))) return true;
        continue;
      }
      if (labelMatchesKey(line, key)) return true;
    }
    return false;
  };
}
