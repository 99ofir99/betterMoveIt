/**
 * Give each live bus to at most one row of a departures board.
 *
 * A line number often has several GTFS route variants (same "500", same headsign, different
 * route_id/alternative). The board shows one row per variant, and every row used to grab the
 * same nearest bus, so one vehicle appeared three times with identical "1 min" ETAs.
 *
 * Live items are handed out soonest first. Each goes to the matching row that has no live bus
 * yet and whose scheduled time is closest to the item's ETA (that is most likely its trip).
 * A row keeps its own schedule when no unclaimed bus fits it.
 *
 * @template G, I
 * @param {G[]} groups board rows
 * @param {I[]} items live vehicles / SIRI visits
 * @param {{
 *   etaMin: (item: I) => number | null,
 *   scheduledMin: (group: G) => number | null,
 *   matches: (group: G, item: I, etaMin: number) => boolean,
 *   key?: (item: I) => string | undefined,
 *   taken?: Set<string>,
 *   skipGroup?: (group: G) => boolean,
 * }} opts `taken` holds vehicle keys already shown on the board; it is updated in place.
 * @returns {Map<G, { item: I, etaMin: number }>}
 */
export function assignLiveToGroups(groups, items, opts) {
  const { etaMin, scheduledMin, matches, key, skipGroup } = opts;
  const taken = opts.taken ?? new Set();
  const out = new Map();
  const ranked = [];
  for (const item of items) {
    const m = etaMin(item);
    if (m == null || !Number.isFinite(m)) continue;
    ranked.push({ item, m });
  }
  ranked.sort((a, b) => a.m - b.m);
  for (const { item, m } of ranked) {
    const k = key?.(item);
    if (k && taken.has(k)) continue;
    let best = null;
    let bestGap = Infinity;
    for (const g of groups) {
      if (out.has(g) || skipGroup?.(g)) continue;
      if (!matches(g, item, m)) continue;
      const s = scheduledMin(g);
      const gap = s == null ? 1e6 : Math.abs(s - m);
      if (gap < bestGap) {
        bestGap = gap;
        best = g;
      }
    }
    if (!best) continue;
    out.set(best, { item, etaMin: m });
    if (k) taken.add(k);
  }
  return out;
}
