/**
 * RAPTOR (Round-Based Public Transit Routing).
 *
 * Plain Dijkstra needs a time-expanded graph, which for this feed is ~10M edges
 * per service day. RAPTOR instead relaxes one "leg" per round: round k holds the
 * best arrival at every stop reachable with exactly k transit legs. That gives us
 * k-leg-bounded answers (and therefore meaningful transfers), while touching only
 * the trips that actually depart from the reached stops.
 *
 * Improvements over textbook RAPTOR that matter in practice here:
 *  - Multi-criteria (Pareto) labels: we keep several non-dominated (arrival,
 *    transfers, walking) tuples per stop, so "fastest" and "fewest changes"
 *    can both be answered from one search.
 *  - Walking transfers are discovered from the spatial grid, not precomputed.
 *  - The access/egress steps are walked, so door-to-door times are real.
 */

import { addDaysDateInt, DAY_SEC, haversine } from './store.js';
import { modeFamily } from './lightRailBrand.js';
import { AT_STOP_M, NO_LIVE, planLiveArrays } from './liveTrips.js';

/**
 * Seconds a rider may reach the stop after a still-coming early bus's projected time
 * and still be offered it. 2026-12-01, 506 at Shoham: projected 10:24:40 from 10:21 on,
 * really there at ~10:26 (timetable 10:27); the planner dropped it, Moovit showed "1 min".
 */
const EARLY_GRACE_SEC = 120;

const INF = 0x7fffffff;
const MAX_ROUNDS = 6;
/** Hard ceiling on transit vehicles in one itinerary (sanity, not preference). */
const MAX_RIDES = 4;
/**
 * Moovit "Best": a simpler trip wins when it arrives within this slack of a
 * more-transfer option. Extra buses that only save a few minutes are dropped.
 */
const TRANSFER_SLACK_SEC = 12 * 60;
/** Soft score penalty per transfer for ranking (≈ one transfer ≈ 12 min). */
const TRANSFER_PENALTY_SEC = 12 * 60;
/** How far from the last board stop to look for parallel corridor lines. */
const CORRIDOR_BOARD_RADIUS_M = 550;
/** Alt last-leg may arrive this much later than the representative and still count. */
const CORRIDOR_ARRIVAL_SLACK_SEC = 20 * 60;
/** Max extra short-names to attach per journey as corridor siblings. */
const CORRIDOR_ALT_LIMIT = 8;
/** Trips shorter than this (straight line) get a direct walking option. */
const DIRECT_WALK_MAX_M = 2500;
/** Before this hour, yesterday's trips with GTFS times past 24:00 are still running. */
const NIGHT_OVERFLOW_SEC = 6 * 3600;
/** Time one plan() may spend on extra options after the first search (see overBudget). */
const PLAN_BUDGET_MS = Number(process.env.PLAN_BUDGET_MS) || 9000;

function journeyScore(j) {
  return j.arrivalSeconds + j.transfers * TRANSFER_PENALTY_SEC;
}

/** True when a journey rides light rail / heavy rail (Moovit keeps these visible). */
function journeyHasRailMode(journey) {
  return (journey?.legs || []).some(
    (l) =>
      l.mode === 'transit' &&
      (modeFamily(l.route?.type, l.route?.typeName) === 'tram' ||
        modeFamily(l.route?.type, l.route?.typeName) === 'rail')
  );
}

/**
 * True when `simpler` should replace `extra` (fewer rides, close enough ETA).
 * Bus-only itineraries must not cull light-rail options (Moovit shows both).
 */
function transferDominated(extra, simpler) {
  if (simpler.transfers >= extra.transfers) return false;
  if (journeyHasRailMode(extra) && !journeyHasRailMode(simpler)) return false;
  if (simpler.arrivalSeconds > extra.arrivalSeconds + TRANSFER_SLACK_SEC) return false;
  if (simpler.durationSec > extra.durationSec + TRANSFER_SLACK_SEC) return false;
  return true;
}

/** Route indices that board/alight at any of the given stops (active day only). */
function routesServingStops(s, stopIds, day) {
  const out = new Set();
  for (const stop of stopIds) {
    if (day) {
      const start = day.start[stop];
      const end = day.start[stop + 1];
      for (let idx = start; idx < end; idx++) {
        out.add(s.tripRoute[s.stopTripTrip[day.pos[idx]]]);
      }
    } else {
      const start = s.stopTripStart[stop];
      const end = s.stopTripStart[stop + 1];
      for (let idx = start; idx < end; idx++) {
        out.add(s.tripRoute[s.stopTripTrip[idx]]);
      }
    }
  }
  return out;
}

/** Clone only the parent chain needed to reconstruct one destination stop. */
function cloneParentChain(parents, destStop) {
  const out = new Map();
  let stop = destStop;
  let p = parents.get(stop);
  let guard = 0;
  while (p && guard++ < 64) {
    out.set(stop, p);
    // Follow the label the step was built on (`prev`), not the stop's label now: a
    // later ride in the same search may have improved that stop since, and its new
    // parent would splice an extra ride into this journey (500 → walk → R1 read back
    // as 500 → 193 → walk → R1).
    if (p.type === 'walk') {
      if (p.fromStop === undefined) break;
      stop = p.fromStop;
    } else {
      stop = p.boardStop;
    }
    p = p.prev !== undefined ? p.prev : parents.get(stop);
  }
  return out;
}

/**
 * Fold back-to-back walk legs into one (e.g. a transfer walk to a stop followed
 * by the last-mile walk from it). A rider sees one "Walk X m" step, not a chain.
 */
export function mergeConsecutiveWalks(legs) {
  const out = [];
  for (const leg of legs) {
    const prev = out[out.length - 1];
    if (prev && prev.mode === 'walk' && leg.mode === 'walk') {
      out[out.length - 1] = {
        ...prev,
        toName: leg.toName,
        to: leg.to,
        distanceM: (prev.distanceM ?? 0) + (leg.distanceM ?? 0),
        durationSec: (prev.durationSec ?? 0) + (leg.durationSec ?? 0),
      };
    } else {
      out.push(leg);
    }
  }
  return out;
}

export class JourneyPlanner {
  constructor(store) {
    this.store = store;
    // Defaults so planOnce() is usable on its own; plan() overrides per request.
    this.walkSpeedMps = 1.35;
    this.maxWalkM = 1200;
    /** @type {Int32Array|null} reused earliest-arrival labels across planOnce calls */
    this._bestBuf = null;
    /** @type {Int32Array|null} trip → board row for the current round */
    this._boardRowBuf = null;
    /** @type {Int32Array|null} generation stamp matching _boardRowBuf */
    this._boardGenBuf = null;
    this._boardGen = 1;
  }

  /** Reuse typed buffers so repeated planOnce calls don't thrash the GC. */
  _ensureSearchBuffers(stopCount, tripCount) {
    if (!this._bestBuf || this._bestBuf.length !== stopCount) {
      this._bestBuf = new Int32Array(stopCount);
    }
    if (!this._boardRowBuf || this._boardRowBuf.length !== tripCount) {
      this._boardRowBuf = new Int32Array(tripCount);
      this._boardGenBuf = new Int32Array(tripCount);
      this._boardGen = 1;
    }
  }

  /**
   * @param {object} p
   * @param {{lat:number,lon:number}} p.from      origin coordinate
   * @param {{lat:number,lon:number}|{stopIndex:number}} p.to  destination
   * @param {number} p.dateInt  YYYYMMDD in feed-local time
   * @param {number} p.dow      0=Sunday
   * @param {number} p.secondsSinceMidnight  departure time (may exceed 86400 for GTFS next-day)
   * @param {{ trips: Map<number, object>, nowMs: number } | null} [p.live]  live trips
   *   (liveTrips.js), only for a search that leaves now. The planner then boards a late
   *   bus that has not come yet, skips one that already went by or will have gone before
   *   the rider gets to the stop, and counts a late bus's lateness in what it connects to.
   *   Leg times in the answer stay the timetable's; the app adds the live delay on top.
   */
  /**
   * `quick`: just the leave-now search (plus one light-rail try), no later departures,
   * ban-sets or corridor siblings. ~2 RAPTOR passes instead of ~15, for the home card,
   * which shows only the soonest arrival (the full plan follows in the background).
   */
  plan({ from, to, dateInt, dow, secondsSinceMidnight, maxWalkM = 1200, walkSpeedMps = 1.35, live = null, quick = false }) {
    const s = this.store;
    const t0 = Date.now();
    this.walkSpeedMps = walkSpeedMps;
    this.maxWalkM = maxWalkM;

    const day = s.ensureDayIndex(dateInt, dow);
    const activeService = day.activeSvc;
    let activeCount = 0;
    for (let i = 0; i < activeService.length; i++) if (activeService[i]) activeCount++;
    if (activeCount === 0) {
      return { journeys: [], reason: 'no_active_service', diagnostics: { activeCount } };
    }
    this._ensureSearchBuffers(s.stopCount, s.tripCount);

    // Stops reachable on foot from each endpoint. For long trips the nearest
    // stops are often local-only, so we also consider a wider ring and let the
    // search decide which of them actually pays off.
    const access = this.collectAccess(from, maxWalkM);
    const destPoint = to.stopIndex !== undefined ? s.stopObject(to.stopIndex) : to;
    const egressByStop = new Map();
    for (const e of s.nearby(destPoint.lat, destPoint.lon, maxWalkM, 24)) {
      egressByStop.set(e.stop, Math.round(e.distance / walkSpeedMps));
    }
    if (access.length === 0 || egressByStop.size === 0) {
      return {
        journeys: [],
        reason: 'no_stops_nearby',
        diagnostics: { access: access.length, egress: egressByStop.size },
      };
    }

    const ctx = {
      access,
      egressByStop,
      destPoint,
      originPoint: from,
      activeService,
      day,
      s,
      live: planLiveArrays(s, live, dateInt),
    };
    const MAX_RESULTS = 8;
    // One answer is up to ~25 searches, and each takes seconds on a small shared CPU
    // (a cross-country trip ran 40+ s and froze every other request meanwhile). The
    // leave-now search always runs; the extra variety stops once the budget is spent.
    const overBudget = () => Date.now() - t0 > PLAN_BUDGET_MS;

    // Primary answer: leave now, arrive as early as possible.
    const journeys = [];
    const seenTrip = new Set();
    const seenRoutes = new Set();

    // Straight-line distance; short trips get one direct walking option (below).
    const straightM = haversine(from.lat, from.lon, destPoint.lat, destPoint.lon);
    const pushJourney = (j, kind) => {
      if (!j) return false;
      // A search can "win" by walking stop to stop with no ride. That detour is
      // always slower than the direct walk, which short trips already get.
      if (!j.transitKey && kind !== 'walk' && straightM < DIRECT_WALK_MAX_M) return false;
      if (j.routes.length > MAX_RIDES) return false;
      // Prefer structural variety (route sequence). Exact trip keys still avoid clones.
      const routeSig = routeSignature(j);
      if (j.transitKey && seenTrip.has(j.transitKey)) return false;
      // Same corridor is OK for later departures; otherwise keep one per route chain.
      if (routeSig && seenRoutes.has(routeSig) && kind !== 'later') return false;
      if (j.transitKey) seenTrip.add(j.transitKey);
      if (routeSig) seenRoutes.add(routeSig);
      j.kind = kind;
      journeys.push(j);
      return true;
    };

    // When the first ride really leaves (a late bus: after its timetable time), so the
    // next search starts after it instead of finding the same bus again.
    const firstBoardSec = (j) => {
      const t = j?.legs?.find((l) => l.mode === 'transit');
      return t?.departure != null ? t.departure + (t.lateSec ?? 0) : (j?.departSeconds ?? null);
    };

    const pullRoundAlternatives = (snapshots, queryDepart) => {
      if (!snapshots?.length) return;
      // One best egress per round (already computed while searching).
      const ordered = [];
      for (let k = 1; k < snapshots.length; k++) {
        const snap = snapshots[k];
        if (snap.bestStop < 0 || snap.bestArrive === INF) continue;
        ordered.push({
          k,
          stop: snap.bestStop,
          walkSec: snap.bestWalk,
          arrive: snap.bestArrive,
        });
      }
      ordered.sort((a, b) => a.k - b.k || a.arrive - b.arrive);
      for (const c of ordered) {
        if (journeys.length >= MAX_RESULTS) break;
        const legs = this.reconstruct(snapshots[c.k].parents, c.stop, c.walkSec, destPoint, from);
        if (!legs) continue;
        const j = this.describe(legs, queryDepart, c.arrive);
        j.rounds = c.k;
        if (!j.transitKey) continue;
        // Skip multi-ride alts that a simpler journey already covers within slack.
        const dominated = journeys.some((p) => transferDominated(j, p));
        if (dominated) continue;
        pushJourney(j, 'alternative');
      }
    };

    // 1) Leave-now search + multi-round alternatives.
    const search = this.planOnce({ ...ctx, departAt: secondsSinceMidnight });
    pushJourney(search?.journey ?? null, 'fastest');
    pullRoundAlternatives(search?.snapshots, secondsSinceMidnight);

    // 1b) After midnight, buses of yesterday's service (GTFS 24:xx, 25:xx…) are still
    //     running. Search them in yesterday's clock (+24h) and shift back to today.
    if (secondsSinceMidnight < NIGHT_OVERFLOW_SEC) {
      const night = s.ensureOverflowIndex(addDaysDateInt(dateInt, -1), (dow + 6) % 7);
      let nightCursor = secondsSinceMidnight + DAY_SEC;
      for (let i = 0; night.total > 0 && i < 3 && journeys.length < MAX_RESULTS; i++) {
        const r = this.planOnce({
          ...ctx,
          day: night,
          activeService: night.activeSvc,
          departAt: nightCursor,
          live: planLiveArrays(s, live, night.dateInt),
        });
        const j = r?.journey;
        if (!j?.transitKey) break;
        const board = firstBoardSec(j);
        shiftJourney(j, -DAY_SEC);
        pushJourney(j, 'later');
        if (board == null) break;
        nightCursor = board + 60;
      }
      // Keep the soonest arrival first so ban-sets / profile start from it.
      journeys.sort((a, b) => a.arrivalSeconds - b.arrivalSeconds);
    }

    // 2) Force different corridors by banning routes from the primary path.
    //    Fixed +15/+30 offsets often reboard the same first bus; bans find real variety.
    const primary = journeys[0];
    if (!quick && primary && journeys.length < MAX_RESULTS) {
      const primaryRoutes = primary.legs
        .filter((l) => l.mode === 'transit')
        .map((l) => l.route.index)
        .filter((i) => Number.isFinite(i));
      const banSets = [];
      // Ban first line → other lines that still reach the same corridor / drop-off.
      if (primaryRoutes[0] != null) banSets.push(new Set([primaryRoutes[0]]));
      // Ban last line → alternatives for the final ride (Moovit end-clamp fodder).
      if (primaryRoutes.length > 1) {
        banSets.push(new Set([primaryRoutes[primaryRoutes.length - 1]]));
      }
      if (primaryRoutes.length > 1) banSets.push(new Set(primaryRoutes));
      for (const bannedRoutes of banSets) {
        if (journeys.length >= MAX_RESULTS || overBudget()) break;
        const alt = this.planOnce({
          ...ctx,
          departAt: secondsSinceMidnight,
          bannedRoutes,
        });
        const altJ = alt?.journey ?? null;
        // Ban-sets often invent extra transfers — keep only if not dominated.
        if (altJ && !journeys.some((p) => transferDominated(altJ, p))) {
          pushJourney(altJ, 'alternative');
        }
        pullRoundAlternatives(alt?.snapshots, secondsSinceMidnight);
      }
    }

    // 3) Profile / range query: keep searching after each boarding so we get
    //    later leave options instead of re-hitting the same first trip.
    //    Round alts are already covered by leave-now / ban searches.
    let cursor = firstBoardSec(journeys[0]);
    if (cursor == null) cursor = secondsSinceMidnight;
    else cursor += 60;
    const profileHorizon = secondsSinceMidnight + 4 * 3600;
    for (let i = 0; !quick && i < 10 && journeys.length < MAX_RESULTS && cursor <= profileHorizon && !overBudget(); i++) {
      const later = this.planOnce({ ...ctx, departAt: cursor });
      if (!later?.journey) break;
      const before = journeys.length;
      // An option a simpler one already beats is dropped at the end anyway; do not let
      // it take a result slot here (late buses make many of those).
      const beaten = journeys.some((p) => transferDominated(later.journey, p));
      if (!beaten) pushJourney(later.journey, 'later');
      const board = firstBoardSec(later.journey);
      if (board == null || board + 60 <= cursor) {
        cursor += 20 * 60;
      } else {
        cursor = board + 60;
      }
      // If nothing new stuck and we are not advancing usefully, stop.
      if (journeys.length === before && i >= 2 && !beaten) break;
    }

    // 4) Moovit mode diversity: when light rail serves the destination area,
    //    surface feeder→R1/R3 itineraries even if buses are faster. Runs even
    //    when MAX_RESULTS is full — buses must not hide the tram card.
    //    Besides "leave now", each bus-only option's first line gets its own
    //    tram try (506 → R1 next to 506 → 40/50), so a tram card from one feeder
    //    (500 → R3) does not hide the same transfer from another feeder.
    const destRoutes = routesServingStops(s, egressByStop.keys(), day);
    const tramDestRoutes = [];
    const banDestBuses = new Set();
    for (const ri of destRoutes) {
      const o = s.routeObject(ri);
      const fam = modeFamily(o.type, o.typeName);
      if (fam === 'tram' || fam === 'rail') tramDestRoutes.push(ri);
      else banDestBuses.add(ri);
    }
    if (tramDestRoutes.length && banDestBuses.size) {
      // Only a simple tram option (one change at most) counts as "already there": a
      // 500 → 193 → R3 found by the round alternatives must not stop the search for
      // the plain 500 → walk → R3, which then culls it (transferDominated).
      const simpleRail = (j) => journeyHasRailMode(j) && j.transfers <= 1;
      const hadRail = journeys.some(simpleRail);
      const ensureSlot = () => {
        if (journeys.length < MAX_RESULTS + 2) return;
        const drop = journeys.findIndex((j) => j.kind === 'later' && !journeyHasRailMode(j));
        if (drop >= 0) journeys.splice(drop, 1);
      };
      const firstRouteIdx = (j) => j?.legs?.find((l) => l.mode === 'transit')?.route?.index;
      const railFirstRoutes = new Set(
        journeys.filter(simpleRail).map(firstRouteIdx).filter((x) => x != null)
      );
      const tryRail = (departAt, keepRoute) => {
        if (overBudget()) return null;
        let bannedRoutes = banDestBuses;
        if (keepRoute != null && banDestBuses.has(keepRoute)) {
          bannedRoutes = new Set(banDestBuses);
          bannedRoutes.delete(keepRoute);
        }
        const r = this.planOnce({ ...ctx, departAt, bannedRoutes });
        const j = r?.journey ?? null;
        if (!j || !journeyHasRailMode(j)) return null;
        // A feeder try may land on another feeder (444's slot finds 506 → R1):
        // keep it unless that first line already has a tram card.
        if (keepRoute != null && railFirstRoutes.has(firstRouteIdx(j))) return null;
        ensureSlot();
        if (!pushJourney(j, 'mode_alt')) return null;
        const fr = firstRouteIdx(j);
        if (fr != null) railFirstRoutes.add(fr);
        return j;
      };

      const railJ = hadRail ? null : tryRail(secondsSinceMidnight, null);

      // Feeder lines of the bus-only options, soonest first.
      const feeders = [];
      const seenFeeder = new Set();
      for (const j of [...journeys].sort((a, b) => a.arrivalSeconds - b.arrivalSeconds)) {
        if (journeyHasRailMode(j) || j.transfers < 1) continue;
        const fr = firstRouteIdx(j);
        if (fr == null || seenFeeder.has(fr)) continue;
        seenFeeder.add(fr);
        feeders.push({ route: fr, departAt: j.departSeconds });
      }
      for (const f of feeders.slice(0, quick ? 0 : 4)) {
        if (railFirstRoutes.has(f.route)) continue;
        tryRail(f.departAt, f.route);
      }

      if (!hadRail && !quick) {
        let railCursor = firstBoardSec(railJ);
        if (railCursor == null) railCursor = secondsSinceMidnight + 20 * 60;
        else railCursor += 60;
        for (let i = 0; i < 2 && railCursor <= profileHorizon && !overBudget(); i++) {
          const laterRail = this.planOnce({
            ...ctx,
            departAt: railCursor,
            bannedRoutes: banDestBuses,
          });
          if (!laterRail?.journey || !journeyHasRailMode(laterRail.journey)) break;
          ensureSlot();
          pushJourney(laterRail.journey, 'mode_alt');
          const board = firstBoardSec(laterRail.journey);
          if (board == null || board + 60 <= railCursor) railCursor += 20 * 60;
          else railCursor = board + 60;
        }
      }
    }

    // A pure walking option is always worth showing for short trips.
    const straight = straightM;
    if (straight > 0 && straight < DIRECT_WALK_MAX_M) {
      const walkSec = Math.round(straight / walkSpeedMps);
      const earliestArrive = journeys.length
        ? Math.min(...journeys.map((j) => j.arrivalSeconds))
        : Infinity;
      if (secondsSinceMidnight + walkSec <= earliestArrive + 10 * 60) {
        pushJourney(
          {
            legs: [
              {
                mode: 'walk',
                fromName: from.name || 'Origin',
                toName: destPoint.name || 'Destination',
                from: { lat: from.lat, lon: from.lon },
                to: { lat: destPoint.lat, lon: destPoint.lon },
                distanceM: Math.round(straight),
                durationSec: walkSec,
              },
            ],
            legSignature: 'walk',
            transitKey: '',
            departSeconds: secondsSinceMidnight,
            arrivalSeconds: secondsSinceMidnight + walkSec,
            durationSec: walkSec,
            transfers: 0,
            walkSec,
            walkMeters: Math.round(straight),
            transitSec: 0,
            routes: [],
            primaryRouteColor: null,
          },
          'walk'
        );
      }
    }

    // Moovit "Best": arrival + transfer penalty. Client re-ranks for explicit prefs.
    journeys.sort(
      (a, b) =>
        journeyScore(a) - journeyScore(b) ||
        a.transfers - b.transfers ||
        a.arrivalSeconds - b.arrivalSeconds ||
        a.durationSec - b.durationSec
    );

    const bestArrival = journeys.length
      ? Math.min(...journeys.map((j) => j.arrivalSeconds))
      : INF;
    const bestDuration = journeys.length
      ? Math.min(...journeys.map((j) => j.durationSec))
      : INF;
    // Cull: near-clones, absurd outliers, and transfer-dominated options
    // (3 buses that only beat a 2-bus by a few minutes).
    const maxDuration = Math.max(2.5 * 3600, bestDuration * 2.25);
    const maxArrival = bestArrival + 75 * 60;

    // Two-pass domination: a 1-transfer option must kill a 3-bus that only
    // wins by a few minutes even when the 3-bus ranks first on raw score.
    const candidates = journeys.filter(
      (j) => j.durationSec <= maxDuration && j.arrivalSeconds <= maxArrival
    );
    const pruned = [];
    for (const j of candidates) {
      if (candidates.some((p) => p !== j && transferDominated(j, p))) continue;
      const sig = routeSignature(j);
      const nearClone = pruned.some((p) => {
        if (routeSignature(p) !== sig) return false;
        return (
          Math.abs(p.departSeconds - j.departSeconds) < 180 &&
          Math.abs(p.arrivalSeconds - j.arrivalSeconds) < 180
        );
      });
      if (!nearClone) pruned.push(j);
    }

    // Ranked on real times; from here on the answer carries timetable times and the
    // app puts each ride's live delay on top (one source for every screen).
    for (const j of pruned) toTimetableTimes(j);

    // Moovit corridor badges: expand last-leg alternatives (1/66/50/82…, 286/186…)
    // into sibling journeys so the client can clamp them onto one card.
    // Siblings are handed out round-robin (each card's best sibling first) so a
    // bus card with many parallels cannot use up the budget before the tram
    // card gets its R1 next to R3.
    const altBudget = quick ? 0 : MAX_RESULTS + CORRIDOR_ALT_LIMIT - pruned.length;
    const altLists = pruned.map((j) =>
      altBudget > 0
        ? this.findLastLegCorridorAlts(j, { egressByStop, activeService, day, s })
        : []
    );
    const extras = [];
    for (let depth = 0; extras.length < altBudget; depth++) {
      let any = false;
      for (const list of altLists) {
        if (extras.length >= altBudget) break;
        const alt = list[depth];
        if (!alt) continue;
        any = true;
        if (alt.transitKey && seenTrip.has(alt.transitKey)) continue;
        if (alt.transitKey) seenTrip.add(alt.transitKey);
        extras.push(alt);
      }
      if (!any) break;
    }
    const realScore = (j) => journeyScore(j) + (j._lateLast ?? 0);
    const byScore = (a, b) =>
      realScore(a) - realScore(b) ||
      a.transfers - b.transfers ||
      a.arrivalSeconds - b.arrivalSeconds;
    // Every real option survives the cap; siblings only fill what is left.
    const kept = [...pruned.slice(0, MAX_RESULTS + CORRIDOR_ALT_LIMIT), ...extras].sort(byScore);
    // Geometry / intermediate stops only for journeys we actually return.
    for (const j of kept) {
      delete j._lateLast;
      this.enrichJourneyDetails(j);
    }

    return {
      // Keep corridor siblings even past MAX_RESULTS so clamp can merge badges.
      journeys: kept,
      diagnostics: {
        rounds: MAX_ROUNDS,
        activeServices: activeCount,
        accessStops: access.length,
        egressStops: egressByStop.size,
        dayTrips: day.total,
        computeMs: Date.now() - t0,
      },
    };
  }
  /**
   * Origin access points. A nearby-stop-only walk radius strands long trips:
   * the closest stops may only serve local lines. So we widen the ring and keep
   * the walk cost real, letting the search reject the far ones when they lose.
   */
  collectAccess(from, maxWalkM) {
    const s = this.store;
    const tight = s.nearby(from.lat, from.lon, maxWalkM, 16);
    const wide = s.nearby(from.lat, from.lon, maxWalkM * 2.5, 24);
    const byStop = new Map();
    for (const e of tight) byStop.set(e.stop, e.distance);
    for (const e of wide) if (!byStop.has(e.stop)) byStop.set(e.stop, e.distance);
    return [...byStop.entries()].map(([stop, distance]) => ({ stop, distance }));
  }

  bestEgress(label, egressByStop) {
    let best = INF;
    for (const [stop, walkSec] of egressByStop) {
      const v = label instanceof Map ? label.get(stop) : label[stop];
      if (v !== undefined && v !== INF && v + walkSec < best) best = v + walkSec;
    }
    return best;
  }

  /** Snapshot only egress stop labels — enough for pick / early-stop / round alts. */
  snapshotEgressLabels(best, egressByStop) {
    const label = new Map();
    for (const stop of egressByStop.keys()) label.set(stop, best[stop]);
    return label;
  }

  /** Best door-to-door egress + the parent chain needed to reconstruct it. */
  snapshotRound(best, bestParents, egressByStop) {
    let bestStop = -1;
    let bestArrive = INF;
    let bestWalk = 0;
    for (const [stop, walkSec] of egressByStop) {
      const v = best[stop];
      if (v !== INF && v + walkSec < bestArrive) {
        bestArrive = v + walkSec;
        bestStop = stop;
        bestWalk = walkSec;
      }
    }
    return {
      label: this.snapshotEgressLabels(best, egressByStop),
      parents: bestStop < 0 ? new Map() : cloneParentChain(bestParents, bestStop),
      bestStop,
      bestWalk,
      bestArrive,
    };
  }

  /**
   * One RAPTOR search from a fixed departure time.
   *
   * Rounds are "exactly k rides". Each round relaxes walking from the previous
   * round's transit frontier, then boards vehicles from everything reachable so
   * far and updates a global best-arrival label. Because the label only ever
   * improves, the number of rides a stop was first reached with is what shapes
   * the resulting itinerary, and no round can silently chain extra rides.
   */
  planOnce({
    access,
    egressByStop,
    destPoint,
    originPoint,
    departAt,
    activeService,
    day,
    s,
    bannedRoutes,
    live,
  }) {
    const walk = (m) => Math.round(m / this.walkSpeedMps);
    const banned = bannedRoutes instanceof Set ? bannedRoutes : null;
    this._ensureSearchBuffers(s.stopCount, s.tripCount);

    // best[stop] = earliest arrival seen so far (any number of rides).
    const best = this._bestBuf;
    best.fill(INF);
    const bestParents = new Map();
    const snapshots = [];
    const boardRowBuf = this._boardRowBuf;
    const boardGenBuf = this._boardGenBuf;
    const dayStart = day?.start;
    // Day index entries are positions in the full stop→trip index (one array, not two).
    const dayPos = day?.pos;
    const useDay = Boolean(dayStart && dayPos);
    // Live view (see plan()): per-trip delay and distance driven, or null.
    const liveDelay = useDay && live ? live.delay : null;
    const liveDist = liveDelay ? live.dist : null;
    const lateAt = liveDelay ? live.lateAt : null;

    // Round 0: walk from the origin to the first stops.
    const reach0 = [];
    for (const a of access) {
      const arrive = departAt + walk(a.distance);
      if (arrive < best[a.stop]) {
        best[a.stop] = arrive;
        bestParents.set(a.stop, {
          type: 'walk',
          from: 'origin',
          distance: a.distance,
          duration: walk(a.distance),
        });
        reach0.push(a.stop);
      }
    }
    snapshots.push(this.snapshotRound(best, bestParents, egressByStop));

    let frontier = reach0.slice();
    const transferStart = s.transferStart;
    const transferStop = s.transferStop;
    const transferDist = s.transferDist;

    for (let round = 1; round <= MAX_ROUNDS && frontier.length; round++) {
      const improved = [];
      const reachableNow = new Set(frontier);

      // ---- step 1: walking from the transit frontier of the previous round
      // A stop that was itself reached on foot (origin access or an earlier
      // transfer walk) may walk on, which lets the search reach stops beyond the
      // access ring. But the new label points back to where that walk *started*
      // (the origin or the stop the rider got off at) with the distances added,
      // so the itinerary shows one "Walk X m" step instead of a chain of
      // stop-to-stop hops.
      for (const stop of frontier) {
        const base = best[stop];
        if (base === INF) continue;
        const here = bestParents.get(stop);
        const walkedIn = here?.type === 'walk' ? here : null;
        const t0 = transferStart[stop];
        const t1 = transferStart[stop + 1];
        for (let ti = t0; ti < t1; ti++) {
          const nStop = transferStop[ti];
          const distance = transferDist[ti];
          const arrive = base + walk(distance);
          if (arrive < best[nStop]) {
            best[nStop] = arrive;
            bestParents.set(
              nStop,
              walkedIn
                ? {
                    ...walkedIn,
                    distance: walkedIn.distance + distance,
                    duration: walkedIn.duration + walk(distance),
                  }
                : {
                    type: 'walk',
                    fromStop: stop,
                    distance,
                    duration: walk(distance),
                    prev: here ?? null,
                  }
            );
            reachableNow.add(nStop);
            improved.push(nStop);
          }
        }
      }

      // ---- step 2: one ride per round, boarded from anything reachable
      // Trips that depart at/after the current best door-to-door arrival cannot
      // improve any label (or enable a later round that does), so we can stop.
      let boardDepCap = INF;
      if (round >= 2) {
        for (const [stop, walkSec] of egressByStop) {
          const v = best[stop];
          if (v !== INF && v + walkSec < boardDepCap) boardDepCap = v + walkSec;
        }
      }

      let boardGen = this._boardGen + 1;
      if (boardGen >= 0x7fffffff) {
        boardGenBuf.fill(0);
        boardGen = 1;
      }
      this._boardGen = boardGen;

      // Board from the labels as they were before this round's rides. A ride found
      // earlier in this loop may improve a stop that is boarded from later in it;
      // reading that new label would chain two rides inside one round (500 → 193 →
      // 42 → R3 counted as two rides, then shown instead of 500 → walk → R3).
      const boardStops = [];
      const boardTimes = [];
      const boardParents = [];
      for (const stop of reachableNow) {
        const t = best[stop];
        if (t === INF) continue;
        boardStops.push(stop);
        boardTimes.push(t);
        boardParents.push(bestParents.get(stop) ?? null);
      }

      for (let bi = 0; bi < boardStops.length; bi++) {
        const stop = boardStops[bi];
        const boardTime = boardTimes[bi];
        // How the rider got here, as of boarding (see cloneParentChain).
        const boardParent = boardParents[bi];

        // Ride `trip` from stop row `row` (it leaves there at timetable time `dep`, running
        // `late` seconds behind) and improve every stop after it.
        const rideFrom = (trip, row, dep, late) => {
          if (boardGenBuf[trip] === boardGen && boardRowBuf[trip] <= row) return;
          boardGenBuf[trip] = boardGen;
          boardRowBuf[trip] = row;
          const tEnd = s.tripStopStart[trip + 1];
          for (let r = row + 1; r < tEnd; r++) {
            const arr = s.stArrival[r] + late;
            const ds = s.stStopIdx[r];
            if (arr < best[ds]) {
              best[ds] = arr;
              bestParents.set(ds, {
                type: 'transit',
                trip,
                boardStop: stop,
                boardRow: row,
                alightStop: ds,
                alightRow: r,
                // Timetable times; `late` is kept beside them.
                departure: dep,
                arrival: arr - late,
                late,
                prev: boardParent,
              });
              improved.push(ds);
            }
          }
        };

        // Late buses whose timetable time here has passed but which are still coming.
        const lateHere = lateAt?.get(stop);
        if (lateHere) {
          for (let i = 0; i < lateHere.length; i += 2) {
            const trip = lateHere[i];
            const row = lateHere[i + 1];
            const dep = s.stDeparture[row];
            const d = liveDelay[trip];
            if (dep >= boardTime || dep + d < boardTime) continue; // on the normal scan / gone
            if (dep >= boardDepCap) continue;
            if (banned && banned.has(s.tripRoute[trip])) continue;
            rideFrom(trip, row, dep, d);
          }
        }

        let start;
        let end;
        if (useDay) {
          start = s.lowerBoundDayStopTrip(day, stop, boardTime);
          end = dayStart[stop + 1];
        } else {
          start = s.lowerBoundStopTrip(stop, boardTime);
          end = s.stopTripStart[stop + 1];
        }

        for (let idx = start; idx < end; idx++) {
          const dep = useDay ? s.dayStopTripDepAt(day, idx) : s.stopTripDepAt(idx);
          if (dep >= boardDepCap) break;
          const trip = s.stopTripTrip[useDay ? dayPos[idx] : idx];
          if (banned && banned.has(s.tripRoute[trip])) continue;
          if (!useDay && activeService && !activeService[s.tripService[trip]]) continue;

          const row = s.stopTripRowAt(useDay ? dayPos[idx] : idx);
          // Seconds a tracked bus runs late; what it reaches is reached that much later.
          let late = 0;
          if (liveDelay) {
            const d = liveDelay[trip];
            if (d !== NO_LIVE) {
              // Gone before the rider can be at the stop (early bus), or already past it.
              // An early time is only a projection, and early buses lose their lead (they
              // wait at time points), so keep one the rider misses by under EARLY_GRACE_SEC.
              if (d < 0 && dep + d + EARLY_GRACE_SEC < boardTime) continue;
              if (liveDist[trip] > s.stDist[row] + AT_STOP_M) continue;
              if (d > 0) late = d;
            }
          }
          rideFrom(trip, row, dep, late);
        }
      }

      const snap = this.snapshotRound(best, bestParents, egressByStop);
      snapshots.push(snap);
      frontier = improved;

      // Stop once more rides no longer beat the previous round by the Moovit slack.
      if (snap.bestArrive < INF && round >= 2) {
        const prevBest = snapshots[snapshots.length - 2]?.bestArrive ?? INF;
        if (snap.bestArrive + 30 >= prevBest) break;
      }
    }

    // ---- choose destination: Moovit Best = arrival + transfer penalty
    // Within a round, best arrival == best score, so one egress per round is enough.
    let pick = null;
    for (let k = 0; k < snapshots.length; k++) {
      const snap = snapshots[k];
      if (snap.bestStop < 0 || snap.bestArrive === INF) continue;
      const arrive = snap.bestArrive;
      const score = arrive + k * TRANSFER_PENALTY_SEC;
      if (
        !pick ||
        score < pick.score ||
        (score === pick.score && k < pick.k) ||
        (score === pick.score && k === pick.k && arrive < pick.arrive)
      ) {
        pick = {
          k,
          stop: snap.bestStop,
          walkSec: snap.bestWalk,
          arrive,
          score,
        };
      }
    }
    if (!pick) return { journey: null, snapshots, debug: 'no_pick' };

    const legs = this.reconstruct(
      snapshots[pick.k].parents,
      pick.stop,
      pick.walkSec,
      destPoint,
      originPoint
    );
    if (!legs) return { journey: null, snapshots, debug: 'reconstruct_failed', pick };
    const j = this.describe(legs, departAt, pick.arrive);
    j.rounds = pick.k;
    return { journey: j, snapshots };
  }

  reconstruct(parent, destStop, egressWalkSec, destPoint, originPoint) {
    const s = this.store;
    const legs = [];
    let stop = destStop;
    let guard = 0;

    // Walk to destination when needed (Moovit last-mile). Skip ~zero walks
    // when the destination is the alighting stop itself.
    const egressFrom = s.stopObject(destStop);
    const egressDistanceM = Math.round(egressWalkSec * this.walkSpeedMps);
    if (egressDistanceM >= 25 || egressWalkSec >= 20) {
      legs.unshift({
        mode: 'walk',
        fromName: egressFrom.name,
        toName: destPoint.name ?? 'Destination',
        from: { lat: egressFrom.lat, lon: egressFrom.lon, stopId: egressFrom.id },
        to: { lat: destPoint.lat, lon: destPoint.lon },
        distanceM: egressDistanceM,
        durationSec: egressWalkSec,
      });
    }

    while (guard++ < 64) {
      const p = parent.get(stop);
      if (!p) break;
      if (p.type === 'walk') {
        const toStop = s.stopObject(stop);
        const fromStop =
          p.fromStop !== undefined
            ? s.stopObject(p.fromStop)
            : originPoint
              ? { lat: originPoint.lat, lon: originPoint.lon, name: originPoint.name || 'Origin', id: undefined }
              : null;
        legs.unshift({
          mode: 'walk',
          fromName: fromStop?.name ?? (p.fromStop !== undefined ? s.stopName[p.fromStop] : 'Origin'),
          toName: toStop.name,
          ...(fromStop
            ? {
                from: {
                  lat: fromStop.lat,
                  lon: fromStop.lon,
                  ...(fromStop.id ? { stopId: fromStop.id } : {}),
                },
              }
            : {}),
          to: { lat: toStop.lat, lon: toStop.lon, stopId: toStop.id },
          distanceM: p.distance,
          durationSec: p.duration,
        });
        if (p.fromStop === undefined) break;
        stop = p.fromStop;
      } else {
        const trip = p.trip;
        const routeIdx = s.tripRoute[trip];
        const route = s.routeObject(routeIdx);
        const boardStop = s.stopObject(p.boardStop);
        const alightStop = s.stopObject(p.alightStop);
        legs.unshift({
          mode: 'transit',
          route,
          headsign: s.tripHeadsign[trip],
          fromName: boardStop.name,
          toName: alightStop.name,
          from: { lat: boardStop.lat, lon: boardStop.lon, stopId: boardStop.id },
          to: { lat: alightStop.lat, lon: alightStop.lon, stopId: alightStop.id },
          departure: p.departure,
          arrival: p.arrival,
          durationSec: p.arrival - p.departure,
          // Defer shape / intermediate stops until the journey is kept.
          _geo: { trip, boardRow: p.boardRow, alightRow: p.alightRow },
          tripId: s.tripGtfsId ? s.tripGtfsId[trip] : undefined,
          // Store trip index (same id the stop boards report), so the app can find this exact bus.
          tripIndex: trip,
          // Seconds the bus was running late when this was planned (see plan()).
          ...(p.late ? { lateSec: p.late } : {}),
        });
        stop = p.boardStop;
      }
    }
    if (legs.length === 0) return null;
    return mergeConsecutiveWalks(legs);
  }

  /** Attach map geometry after pruning so discarded candidates skip the work. */
  enrichJourneyDetails(journey) {
    if (!journey?.legs) return;
    for (const leg of journey.legs) {
      if (leg.mode !== 'transit' || !leg._geo) continue;
      const { trip, boardRow, alightRow, shift = 0 } = leg._geo;
      leg.intermediateStops = this.intermediateStops(trip, boardRow, alightRow);
      if (shift) {
        for (const st of leg.intermediateStops) {
          st.arrival += shift;
          st.departure += shift;
        }
      }
      leg.geometry = this.legGeometry(trip, boardRow, alightRow);
      delete leg._geo;
    }
  }

  intermediateStops(trip, fromRow, toRow) {
    const s = this.store;
    const out = [];
    for (let r = fromRow; r <= toRow; r++) {
      const stop = s.stopObject(s.stStopIdx[r]);
      out.push({
        name: stop.name,
        id: stop.id,
        code: stop.code,
        arrival: s.stArrival[r],
        departure: s.stDeparture[r],
        lat: stop.lat,
        lon: stop.lon,
      });
    }
    return out;
  }

  /**
   * Slice the trip's shape between board and alight stops.
   * Always nearest-vertex slice — returning the full GTFS shape made routes
   * snake across the whole country (and look like they go into the sea).
   */
  legGeometry(trip, fromRow, toRow) {
    const s = this.store;
    const a = s.stopObject(s.stStopIdx[fromRow]);
    const b = s.stopObject(s.stStopIdx[toRow]);
    const shapeIdx = s.tripShape[trip];
    if (shapeIdx < 0) {
      return [
        [a.lat, a.lon],
        [b.lat, b.lon],
      ];
    }
    const full = s.tripPolyline(shapeIdx);
    if (full.length < 2) {
      return [
        [a.lat, a.lon],
        [b.lat, b.lon],
      ];
    }

    const i0 = nearestVertex(full, a.lat, a.lon);
    const i1 = nearestVertex(full, b.lat, b.lon);
    if (i0 === i1) {
      return [
        [a.lat, a.lon],
        [b.lat, b.lon],
      ];
    }
    const sliced = i0 < i1 ? full.slice(i0, i1 + 1) : full.slice(i1, i0 + 1).reverse();
    // Anchor endpoints exactly on the stop coordinates.
    if (sliced.length >= 2) {
      sliced[0] = [a.lat, a.lon];
      sliced[sliced.length - 1] = [b.lat, b.lon];
    }
    return sliced;
  }

  /**
   * Other lines that board near the last transfer and drop near the same
   * alight / destination (Moovit "take any of 1 / 66 / 50 / 82"). Returns
   * full sibling journeys so client-side clamp can merge the badges.
   */
  findLastLegCorridorAlts(journey, { egressByStop, activeService, day, s }) {
    const legs = journey?.legs;
    if (!legs?.length) return [];
    let lastIdx = -1;
    for (let i = 0; i < legs.length; i++) if (legs[i].mode === 'transit') lastIdx = i;
    if (lastIdx < 0) return [];
    const last = legs[lastIdx];
    if (!last?.from || !last?.to || !last.route) return [];

    // Where the rider is before this ride and when: off the previous ride, or leaving
    // the origin. A sibling line may board at another stop up to 550 m away, so the walk
    // there has to fit (it used to be ignored: "change in 30 s to a stop 480 m away").
    const before = legs.slice(0, lastIdx);
    const after = legs.slice(lastIdx + 1);
    const walkIn = before.length && before[before.length - 1].mode === 'walk' ? before[before.length - 1] : null;
    const prevRide = [...before].reverse().find((l) => l.mode === 'transit') ?? null;
    const walkInFrom = walkIn?.from ?? prevRide?.to ?? last.from;
    const walkInFromName = walkIn?.fromName ?? prevRide?.toName ?? last.fromName;
    let readySec;
    if (prevRide && Number.isFinite(prevRide.arrival)) {
      readySec = prevRide.arrival + (prevRide.lateSec ?? 0);
    } else {
      // First ride: the moment the rider leaves for the planned one.
      readySec = last.departure - 120 - (walkIn?.durationSec ?? 0);
    }
    // A line the journey already rides is not "another option" for its last ride.
    const usedNames = new Set(
      legs
        .filter((l) => l.mode === 'transit')
        .map((l) => (l.route.displayName || l.route.shortName || '').trim())
    );

    // Stay on the same drop-off corridor — do NOT use the full 1.6 km egress
    // ring (that pulled in unrelated Petah Tikva streets as "alts").
    const alightTargets = new Set();
    for (const e of s.nearby(last.to.lat, last.to.lon, 450, 20)) alightTargets.add(e.stop);
    if (last.to.stopId) {
      const ti = s.stopIndexByGtfsId.get(last.to.stopId);
      if (ti !== undefined) alightTargets.add(ti);
    }
    // Also accept stops that are themselves tight destination egress.
    for (const [stop, walkSec] of egressByStop) {
      if (walkSec <= 360) alightTargets.add(stop); // ≤ ~6 min walk to dest
    }

    const boardStops = s.nearby(last.from.lat, last.from.lon, CORRIDOR_BOARD_RADIUS_M, 28);
    if (last.from.stopId) {
      const bi = s.stopIndexByGtfsId.get(last.from.stopId);
      if (bi !== undefined && !boardStops.some((n) => n.stop === bi)) {
        boardStops.unshift({ stop: bi, distance: 0 });
      }
    }

    const primaryName = (last.route.displayName || last.route.shortName || '').trim();
    const primaryFamily = modeFamily(last.route.type, last.route.typeName);
    const arrivalCap = last.arrival + CORRIDOR_ARRIVAL_SLACK_SEC;
    /** @type {Map<string, { routeIdx: number, trip: number, boardStop: number, boardRow: number, alightStop: number, alightRow: number, departure: number, arrival: number }>} */
    const bestByName = new Map();
    const useDay = Boolean(day?.start && day?.pos);

    const depCap = readySec + 2.5 * 3600;
    for (const n of boardStops) {
      const stop = n.stop;
      const walkInM = haversine(walkInFrom.lat, walkInFrom.lon, s.stopLat[stop], s.stopLon[stop]);
      if (walkInM > Math.max(this.maxWalkM ?? 1200, 300)) continue;
      const stopReady = readySec + Math.round(walkInM / this.walkSpeedMps);
      const start = useDay
        ? s.lowerBoundDayStopTrip(day, stop, stopReady)
        : s.lowerBoundStopTrip(stop, stopReady);
      const end = useDay ? day.start[stop + 1] : s.stopTripStart[stop + 1];
      for (let idx = start; idx < end; idx++) {
        const dep = useDay ? s.dayStopTripDepAt(day, idx) : s.stopTripDepAt(idx);
        if (dep > depCap) break; // sorted by dep
        const trip = s.stopTripTrip[useDay ? day.pos[idx] : idx];
        if (!useDay && activeService && !activeService[s.tripService[trip]]) continue;
        const routeIdx = s.tripRoute[trip];
        const cand = s.routeObject(routeIdx);
        // Never bundle light rail into a bus corridor chip (Moovit keeps R1 separate).
        if (modeFamily(cand.type, cand.typeName) !== primaryFamily) continue;
        const sn = (cand.displayName || cand.shortName || '').trim();
        if (!sn || sn === primaryName || usedNames.has(sn)) continue;
        const prev = bestByName.get(sn);
        if (prev && prev.departure <= dep) continue;

        const row = s.stopTripRowAt(useDay ? day.pos[idx] : idx);
        const tEnd = s.tripStopStart[trip + 1];
        let hit = null;
        for (let r = row + 1; r < tEnd; r++) {
          const ds = s.stStopIdx[r];
          if (!alightTargets.has(ds)) continue;
          const arr = s.stArrival[r];
          if (arr > arrivalCap) break;
          hit = { alightStop: ds, alightRow: r, arrival: arr };
          break;
        }
        if (!hit) continue;
        bestByName.set(sn, {
          routeIdx,
          trip,
          boardStop: stop,
          boardRow: row,
          alightStop: hit.alightStop,
          alightRow: hit.alightRow,
          departure: dep,
          arrival: hit.arrival,
        });
      }
    }

    const ranked = [...bestByName.values()]
      .sort((a, b) => a.arrival - b.arrival || a.departure - b.departure)
      .slice(0, CORRIDOR_ALT_LIMIT);

    const out = [];
    for (const alt of ranked) {
      const route = s.routeObject(alt.routeIdx);
      const boardStop = s.stopObject(alt.boardStop);
      const alightStop = s.stopObject(alt.alightStop);
      const altLeg = {
        mode: 'transit',
        route,
        headsign: s.tripHeadsign[alt.trip],
        fromName: boardStop.name,
        toName: alightStop.name,
        from: { lat: boardStop.lat, lon: boardStop.lon, stopId: boardStop.id },
        to: { lat: alightStop.lat, lon: alightStop.lon, stopId: alightStop.id },
        departure: alt.departure,
        arrival: alt.arrival,
        durationSec: alt.arrival - alt.departure,
        _geo: { trip: alt.trip, boardRow: alt.boardRow, alightRow: alt.alightRow },
        tripId: s.tripGtfsId ? s.tripGtfsId[alt.trip] : undefined,
        tripIndex: alt.trip,
      };
      // The walks around the ride follow the sibling's own stops (they used to keep
      // the planned line's: "board at stop A" after a walk that ended at stop B).
      const walk = (fromPt, fromName, toPt, toName) => {
        const m = haversine(fromPt.lat, fromPt.lon, toPt.lat, toPt.lon);
        if (m < 25) return [];
        return [{
          mode: 'walk',
          fromName,
          toName,
          from: fromPt,
          to: toPt,
          distanceM: Math.round(m),
          durationSec: Math.round(m / this.walkSpeedMps),
        }];
      };
      const head = walkIn ? before.slice(0, -1) : before;
      const walkOut = after.length && after[0].mode === 'walk' ? after[0] : null;
      const tail = walkOut ? after.slice(1) : after;
      const outTo = walkOut?.to ?? last.to;
      const outLegs = walk(altLeg.to, altLeg.toName, outTo, walkOut?.toName ?? last.toName);
      const newLegs = [
        ...head,
        ...walk(walkInFrom, walkInFromName, altLeg.from, altLeg.fromName),
        altLeg,
        ...outLegs,
        ...tail,
      ];
      const arriveAt = alt.arrival + (outLegs[0]?.durationSec ?? 0);
      const j = this.describe(newLegs, journey.departSeconds, arriveAt);
      // `arriveAt` is already a timetable time here; only the leave time was real.
      if (j._late) {
        j._late.last = 0;
        toTimetableTimes(j);
      }
      j.kind = 'corridor_alt';
      j.corridorOf = journey.transitKey;
      out.push(j);
    }
    return out;
  }

  /**
   * When the rider should leave home for this itinerary: first boarding minus
   * the access walks before it, minus one minute of slack so minute-rounded
   * walk labels can't push you past the bus (e.g. leave 8:22 + "2 min" walk
   * must not aim at an 8:23 departure). Never the planner query time ("now").
   */
  journeyDepartSeconds(legs, fallbackDepart) {
    const firstTransit = legs.find((l) => l.mode === 'transit');
    if (!firstTransit || firstTransit.departure == null) return fallbackDepart;
    let walkBefore = 0;
    for (const l of legs) {
      if (l.mode === 'transit') break;
      walkBefore += l.durationSec || 0;
    }
    const LEAVE_SLACK_SEC = 60;
    let leave = firstTransit.departure - walkBefore - LEAVE_SLACK_SEC;
    if (leave < 0) leave += 86400;
    return leave;
  }

  describe(legs, queryDepartAt, arriveAt) {
    let walkSec = 0;
    let transitSec = 0;
    let walkM = 0;
    const routes = [];
    for (const l of legs) {
      if (l.mode === 'walk') {
        walkSec += l.durationSec;
        walkM += l.distanceM ?? 0;
      } else {
        transitSec += l.durationSec;
        routes.push(l.route.displayName);
      }
    }
    // Transfers = number of rides minus one.
    const transfers = Math.max(0, routes.length - 1);
    const sig = legs.map((l) => (l.mode === 'transit' ? `${l.route.index}@${l.departure}` : 'w')).join('>');
    // Routes actually ridden, which is what makes two options "the same journey".
    const transitKey = legs
      .filter((l) => l.mode === 'transit')
      .map((l) => `${l.route.index}:${l.departure}`)
      .join('|');

    // Travel time = leave-for-this-trip → arrive (not query-now → arrive).
    // With live data a search runs on real times: a late first bus is left for later,
    // a late last bus arrives later. plan() turns these back into timetable times
    // (toTimetableTimes) once the options are ranked.
    let lateFirst = 0;
    let lateLast = 0;
    let firstSeen = false;
    for (const l of legs) {
      if (l.mode !== 'transit') continue;
      if (!firstSeen) lateFirst = l.lateSec ?? 0;
      firstSeen = true;
      lateLast = l.lateSec ?? 0;
    }
    const departSeconds = this.journeyDepartSeconds(legs, queryDepartAt) + lateFirst;
    let durationSec = arriveAt - departSeconds;
    // Guard against crossed midnight / GTFS day wrap weirdness.
    if (durationSec < 0) durationSec += 86400;
    if (durationSec < 0 || durationSec > 16 * 3600) {
      durationSec = Math.max(0, walkSec + transitSec);
    }

    return {
      legs,
      legSignature: sig,
      transitKey,
      departSeconds,
      arrivalSeconds: arriveAt,
      durationSec,
      transfers,
      walkSec,
      walkMeters: Math.round(walkM),
      transitSec,
      routes,
      primaryRouteColor: legs.find((l) => l.mode === 'transit')?.route.color || null,
      ...(lateFirst || lateLast ? { _late: { first: lateFirst, last: lateLast } } : {}),
    };
  }
}

/** Real (live) journey times back to the timetable's; see describe(). */
function toTimetableTimes(j) {
  const late = j._late;
  if (!late) return;
  delete j._late;
  j.departSeconds -= late.first;
  j.arrivalSeconds -= late.last;
  j.durationSec = Math.max(0, j.arrivalSeconds - j.departSeconds);
  j._lateLast = late.last;
}

/**
 * Move a journey found in another service day's clock (yesterday's 24:30) onto
 * today's clock (00:30). Leg times, keys and deferred stop times all shift.
 */
function shiftJourney(j, shift) {
  for (const l of j.legs) {
    if (l.mode !== 'transit') continue;
    l.departure += shift;
    l.arrival += shift;
    if (l._geo) l._geo.shift = (l._geo.shift ?? 0) + shift;
  }
  j.departSeconds += shift;
  j.arrivalSeconds += shift;
  j.legSignature = j.legs
    .map((l) => (l.mode === 'transit' ? `${l.route.index}@${l.departure}` : 'w'))
    .join('>');
  j.transitKey = j.legs
    .filter((l) => l.mode === 'transit')
    .map((l) => `${l.route.index}:${l.departure}`)
    .join('|');
  return j;
}

/** Route indices only — used to keep structurally different alternatives. */
function routeSignature(journey) {
  if (!journey?.legs) return '';
  return journey.legs
    .filter((l) => l.mode === 'transit')
    .map((l) => l.route?.index)
    .join('>');
}

function nearestVertex(pts, lat, lon) {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const d = (pts[i][0] - lat) ** 2 + (pts[i][1] - lon) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}
