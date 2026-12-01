# BetterMoveIt — codebase map

Ad-free Israeli transit PWA. npm workspaces monorepo: **Express API + RAPTOR router** over a
binary GTFS store (`server/`), **React 18 + Vite + MapLibre PWA** (`web/`), offline data
tools (`tools/`). Node 20 (`.node-version` = 20.19), ESM everywhere. No lint config.

## Commands

| Command | What it does |
| --- | --- |
| `npm run setup` | Install deps, get transit data (real if present, else synthetic sample), typecheck + test. Idempotent, ~12 s fresh |
| `npm run dev` | API on :8787 (`node --watch`) + Vite on :5173 with HMR; Vite proxies `/api` → :8787 |
| `npm run dev:debug` | Same, API with `--inspect` on :9229 |
| `npm test` / `npm run test:watch` | `node --test` for tools/lib (CSV parser), `server/src/raptor.test.mjs` (router, fake in-memory store) and `liveTrips.test.mjs` (live times, on the sample feed) + Vitest for web (`web/src/**/*.test.ts`) |
| `npm run check` | `tsc --noEmit` for web (strict, `noUnusedLocals`) |
| `npm run verify` | check + test + production build |
| `npm run smoke` | Boot API on :8797 and hit every endpoint; `SMOKE_URL=…` to target a running server |
| `npm run routes` / `bench` | RAPTOR sample trips / timing (coordinates assume the real national feed) |
| `npm run data` | Real store → `data/gtfs-dist` (`GTFS_DIST_URL` if set, else LFS archive `deploy/gtfs-dist.tgz`, else MOT download + ingest, ~8 GB RAM) |
| `npm run data:sample` | Rebuild synthetic feed → `data/gtfs-sample` (26 stops, 4 lines, <1 s) |

Single test file: `cd web && npx vitest run src/lib/sort.test.ts`.
VS Code: `.vscode/launch.json` has server launch/attach, Chrome on Vite, debug current test file,
run current tool script, and a "Full stack" compound.

## Data

- Server loads the first of: `$GTFS_DATA_DIR`, `data/gtfs-dist` (cwd and parent), a Windows dev
  path, then `data/gtfs-sample` (logs a SAMPLE warning). See `getStore()` in `server/src/store.js`.
- `deploy/gtfs-dist.tgz` is Git LFS (64 MB). In a fresh clone without `git lfs pull` it is a
  ~130-byte pointer; `tools/prepare-data.mjs` detects this and moves on to the next source.
- GTFS CSV is parsed by `tools/lib/csv.mjs` (ingest + filter-gtfs). MOT writes Hebrew abbreviations with a bare `"` (e.g. `ת"א`) in unquoted fields; a quote only opens a quoted field at the start of a field. The old per-line quote counting merged/dropped ~3.4% of trips.
- `ingest.mjs --days=N [--from=YYYYMMDD]` (or `INGEST_DAYS`) keeps only trips running in that window. Measured server RSS on the 2026-11-26 MOT feed: whole feed ~800 MB peak, 14 days ~620 MB, 7 days ~495 MB (Render free tier is 512 MB). A windowed store must be rebuilt before the window runs out (`meta.json` → `serviceWindow`).
- Nightly data: `.github/workflows/gtfs-data.yml` builds a `GTFS_DAYS`-day store (default 7; 10 days ran at ~495 MB on Render free, too close to 512) and publishes it as release asset `gtfs-data/gtfs-dist.tgz`, then POSTs every URL in secret `RENDER_DEPLOY_HOOKS`. A Render service picks it up with `GTFS_DIST_URL=https://github.com/99ofir99/betterMoveIt/releases/download/gtfs-data/gtfs-dist.tgz` (it wins over the bundled `deploy/gtfs-dist.tgz`; without it the bundle is used as before). `schedule` only runs from the default branch.
- Binary format is written by `tools/ingest/ingest.mjs` and read by `TransitStore` in
  `store.js` — change both together. `stop_times.bin` is unpadded typed-array columns: an odd
  stop_times row count misaligns the Float32 column; `TransitStore` then copies that one column
  instead of viewing it in place.
- Sample feed: fake lines in central Tel Aviv (bus 1 E–W, bus 5 N–S crossing it, Tevel tram R1,
  rail Haifa–TLV–Airport–Jerusalem), all days 05:00–25:00. Plan e.g. `{from:{lat:32.087,lon:34.771},to:{lat:32.113,lon:34.78}}`.
- Memory on a 512 MB host: the store is ~290 MB of typed arrays outside the JS heap, each cached day index is ~36 MB (two kept: today + tomorrow's peek; `ensureDayIndex` evicts before it builds), so `npm start` caps the heap (`--max-old-space-size=150`, young generation 2 MB). Without the cap the heap grew lazily to 240 MB and Render OOM-killed the server with ~9 riders on it (2026-12-01). `PLAN_BUDGET_MS` (default 9000) stops a plan's extra searches once spent.
- `.env` at repo root is loaded by `server/src/env.js` (imported first in `index.js`); see `.env.example`.

## Server (`server/src/`)

| File | Role |
| --- | --- |
| `index.js` | Express app, all `/api/*` routes, `feedClock()` (Asia/Jerusalem date/time/dow), serves `web/dist` if built |
| `store.js` | `TransitStore`: loads binary files, stop/route search, nearby grid, stop→trips index, walking transfers, `routeDetail` |
| `raptor.js` | `JourneyPlanner.plan({from,to,dateInt,dow,secondsSinceMidnight})` — RAPTOR rounds, ranking, leg geometry |
| `departures.js` | Departure boards (`departuresAtStop`, `nextForRouteAtStop`) incl. tomorrow-morning peek |
| `siri.js` | Live data: MOT SIRI-SM with `MOT_KEY`, else Hasadna fallback; vehicles + stop monitoring |
| `hasadna.js` | Vehicle positions without a key: raw MOT SIRI snapshots first (`siriRaw.js`), Open Bus Stride API as fallback when they fail or lag >4 min (merged, freshest fix per bus) |
| `siriRaw.js` | Hasadna requester's raw per-minute MOT SIRI files (`open-bus-siri-requester.hasadna.org.il/YYYY/MM/DD/HH/MM.br`). ~1 min old even when Stride lags 5-12 min at weekday peak. `DistanceFromStop` there = metres from journey start. `SIRI_RAW=0` turns it off; off by default when `HASADNA_VEHICLE_URL` (mock) is set |
| `liveTrips.js` | Live arrival times (Hasadna feed): ties each bus to its exact timetable trip (route_id + first-stop departure), one delay per trip; `liveStopEta`, `liveForPlannedTrip`, `planLiveArrays` |
| `vehicleEta.js` / `arrivalAccuracy.js` | Older ETA from GPS positions (MOT_KEY path only); live/estimated/scheduled accuracy tiers |
| `lightRailBrand.js` | Tevel (agency 22) / Jerusalem tram (21) branding, route_type 0 fix |

Endpoints: `health`, `search`, `nearby`, `stop/:id`, `stop/:id/departures`, `lines/search`,
`lines/:idx`, `lines/:idx/schedule`, `vehicles`, `alerts`, `POST plan`, `trips/live`, `geocode` (Nominatim),
`walk` (OSRM). Lines use the numeric route **index**, stops use the GTFS **stop_id**.
`geocode`, `walk`, `vehicles` call third parties and fail (502/empty) in sandboxes.

**Arrival times: one rule everywhere.** A tracked bus has one delay (GPS time minus the
timetable time at its distance along the route); its time at any stop is timetable + delay.
Stop boards, the line screen, `trips/live` and the planner all use `liveTrips.js`, so the same
bus shows the same time on every screen. Measured on 5,816 real rides: mean error 0.7 min
(0–3 min ahead) to 4.6 min (20–30 min ahead), vs 5–8 min for the timetable. A bus waiting at
its first stop before its time keeps the timetable (no live colour). `POST plan` (leave now
only) boards late buses that are still coming and skips ones that already passed; leg times in
the answer stay timetable times (`lateSec` beside them), the app adds the live delay.

## Web (`web/src/`)

- `App.tsx` (~1400 lines): screen composition and navigation between tabs/sheets.
- `lib/` — logic only, no rendering. Key: `api.ts` (only place that builds URLs), `useAppState.ts`
  (geolocation, search, planning, selection), `useActiveTrip.ts` + `tripGuidance.ts` (live
  directions), `tripLive.ts` (shared store of planned rides' live delay, polls `trips/live`)
  + `liveJourney.ts` (pure: planned journey + delays → the times every screen shows; read
  journeys through `useLiveJourney` / `useLiveLeg`, never mix in board times), `clampJourneys.ts` (bundle equivalent journeys into corridors), `sort.ts`,
  `favorites.ts` / `history.ts` / `settings.ts` / `tripSession.ts` (localStorage), `mapStyle.ts`.
- `components/` — presentation; each tab is a folder with `X.tsx` + `useX.ts` + `types.ts`
  (`NearbyTab`, `LinesTab`, `FavoritesTab`, `MoreTab`, `StopPanel`, `LineDetailPanel`, …);
  `trip/` live-trip UI, `directions/` + `results/` planner UI, `MapCanvas.tsx` MapLibre.
- i18n: `lib/i18n.ts` — `t('English source {name}', { name })`, Hebrew in `lib/i18n.he.ts` keyed by the English text (missing key → English). Locale comes from Settings (`settings.locale`); `useLocale()` in `App` re-renders the tree and `<html dir>` flips to `rtl`. CSS uses logical properties (`inset-inline-*`, `padding-inline`, `text-align: start`) so RTL mirrors; direction glyphs get `.rtl-flip`. Add every new UI string through `t()` and to `i18n.he.ts` (`i18n.test.ts` checks placeholder parity).
- Shared types: `web/src/types.ts`. Tests sit next to the module (`foo.ts` + `foo.test.ts`).
- PWA service worker is off in dev (`PWA_DEV=1` to enable); `main.tsx` unregisters stale SWs.

## Conventions

- Keep logic in `web/src/lib/` and pure where possible so it can be unit-tested.
- UI mirrors Moovit behaviour; comments often cite the Moovit screen being matched.
- Deploy: Render runs `npm run build:render` then `npm start` (single process serves API + UI).
- `tools/_*.py` are local Android-automation scripts used to study the reference app, not part of the build.
