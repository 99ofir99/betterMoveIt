/**
 * Map canvas. This is the only component that touches MapLibre; everything else
 * passes plain data in.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import maplibregl, { type LngLatBoundsLike } from 'maplibre-gl';
import { ensureRtlTextPlugin } from '../lib/rtlTextPlugin';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Journey, LatLon, Stop, VehiclePosition, VehicleRouteResponse } from '../types';
import { journeyEndpoints } from '../lib/journeyMap';
import { journeyLegColors } from '../lib/journeyLegColors';
import { lineDisplayColor } from '../lib/lineColor';
import { journeyTransfers } from '../lib/journeyTransfers';
import {
  applyMoovitNightPalette,
  applyUprightLabels,
  buildRasterStyle,
  DEFAULT_MAP_STYLE_URL,
} from '../lib/mapStyle';
import { getOverlayCameraPadding, visibleTargetOffset } from '../lib/mapOverlayPadding';
import { LiveVehicleLayer, pickSpotlight } from './map/liveVehicleLayer';
import type { LiveFocusRequest } from './map/types';
import {
  toPreferredKeySet,
  vehicleMatchesPreferred,
} from '../lib/prioritizeVehicles';
import { t } from '../lib/i18n';
import { rideStops, type RideStop } from '../lib/stopArrivalEta';
import { RideStopPopup } from './map/RideStopPopup';
import { VehicleStopPopup } from './map/VehicleStopPopup';

interface MapCanvasProps {
  center: LatLon;
  stops: Stop[];
  journey: Journey | null;
  userLocation: LatLon | null;
  /** Device/GPS facing direction in degrees (0 = north). */
  headingDeg?: number | null;
  onStopClick: (stop: Stop) => void;
  onMapClick: (point: LatLon) => void;
  fitToJourney: boolean;
  /**
   * Bump to force another fitBounds even when the same journey object is still
   * selected (e.g. opening Directions detail for the already-highlighted card).
   */
  fitKey?: number;
  /** Recenters map on the user when tapped (location FAB). */
  onLocate?: () => void;
  /** Optional polyline for a selected line ([lat, lon][]). */
  lineGeometry?: [number, number][] | null;
  /** Faint alternate journey paths ([lat, lon][] per journey). */
  ghostJourneyPolylines?: [number, number][][];
  /** Card index of each ghost path (same order); enables tapping a grey route. */
  ghostJourneyIndices?: number[];
  /** Tap on a grey alternative route → its card index. */
  onGhostClick?: (index: number) => void;
  vehicles?: VehiclePosition[];
  /** Faint line where each journey bus drives before the boarding stop ([lat, lon][] each). */
  approachLines?: [number, number][][];
  /**
   * When set, non-active journey legs are dimmed to this leg index.
   * Used during active trip mode to focus on the current leg.
   */
  activeLegIndex?: number | null;
  /**
   * When true, the map smoothly follows the user's GPS position on every update.
   * Intended for active trip mode; disables the passive center-on-change behaviour.
   */
  followUser?: boolean;
  /** Zoom while following the rider (riding wants more road ahead than walking). */
  followZoom?: number;
  /**
   * When set (and different from activeLegIndex), one-shot pans + fits the map
   * to show that journey leg's geometry. Used when user pages the LegPager dots
   * during an active trip so they can preview upcoming/past legs on the map.
   */
  focusLegIndex?: number | null;
  /**
   * Fired when the user manually drags/pans the map (not programmatic easeTo).
   * Used by the parent to show a "Recenter" button.
   */
  onUserPan?: () => void;
  /**
   * Bumping `key` (Live location pressed) fits the camera to the tracked buses
   * nearest `near` (e.g. the boarding stop) and makes them blink.
   * Optional `preferredKeys` limits the blink to the next journey line(s).
   */
  liveFocus?: LiveFocusRequest | null;
  /**
   * Bumping it centres the map on the user's location above the bottom sheet,
   * exactly like pressing the locate button (used when the Stations tab opens).
   */
  recenterKey?: number;
  /** Vehicles still loading — a pending focus waits instead of giving up. */
  liveFocusLoading?: boolean;
  /** Reports how many buses were spotlighted (0 = none reporting right now). */
  onLiveFocusDone?: (count: number) => void;
  /**
   * Draw every stop of the journey's rides as small dots; tapping one shows when
   * the bus is expected there. On in route detail and during a trip.
   */
  showRideStops?: boolean;
  /** Tap on a live bus marker. */
  onVehicleClick?: (v: VehiclePosition) => void;
  /** A tapped bus's whole route: driven part grey, the rest coloured, stops tappable. */
  vehicleRoute?: { data: VehicleRouteResponse; vehicleId: string } | null;
}

const VROUTE_STOPS_ID = 'vroute-stops';

const RIDE_STOPS_ID = 'journey-ride-stops';

/** @deprecated Prefer VECTOR_STYLE_URL / mapStyle helpers. Kept for external imports. */
export const BASEMAP_TILE_URL =
  'https://mt0.google.com/vt/lyrs=m&x={x}&y={y}&z={z}';

class LocateFabControl implements maplibregl.IControl {
  private container?: HTMLDivElement;
  private button?: HTMLButtonElement;
  private active = false;

  constructor(private readonly onLocate: () => void) {}

  onAdd(): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'maplibregl-ctrl map-locate-ctrl';
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'map-locate-fab';
    el.setAttribute('aria-label', t('My location'));
    el.innerHTML =
      '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm8.94 3A8.994 8.994 0 0 0 13 3.06V1h-2v2.06A8.994 8.994 0 0 0 3.06 11H1v2h2.06A8.994 8.994 0 0 0 11 20.94V23h2v-2.06A8.994 8.994 0 0 0 20.94 13H23v-2h-2.06zM12 19c-3.87 0-7-3.13-7-7s3.13-7 7-7 7 3.13 7 7-3.13 7-7 7z"/></svg>';
    el.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this.onLocate();
    });
    this.button = el;
    this.setActive(this.active);
    wrap.appendChild(el);
    this.container = wrap;
    return wrap;
  }

  /** "Following you" look (Moovit fills the button while the map sits on you). */
  setActive(active: boolean): void {
    this.active = active;
    this.button?.classList.toggle('map-locate-fab--active', active);
  }

  onRemove(): void {
    this.container?.remove();
    this.container = undefined;
    this.button = undefined;
  }
}

function buildYouMarkerElement(headingDeg: number | null | undefined): HTMLDivElement {
  const el = document.createElement('div');
  el.className = 'you-marker';
  const hasHeading = headingDeg != null && Number.isFinite(headingDeg);
  // Cone points "up" in marker space; Marker.setRotation(heading) + map alignment turns it.
  el.innerHTML = `
    <div class="you-marker__cone"${hasHeading ? '' : ' hidden'}></div>
    <div class="you-marker__dot"></div>
  `;
  return el;
}

function upsertGlowLineLayer(
  map: maplibregl.Map,
  layerId: string,
  srcId: string,
  color: string,
  width: number,
  opacity: number,
  extra?: {
    dasharray?: number[];
    underColor?: string;
    underWidth?: number;
    /** Dashed walks read clearer with butt caps than round. */
    lineCap?: 'butt' | 'round' | 'square';
  }
) {
  const glowId = `${layerId}-glow`;
  const lineCap = extra?.lineCap ?? 'round';
  const glowPaint: Record<string, unknown> = {
    'line-color': extra?.underColor ?? '#06080c',
    'line-width': extra?.underWidth ?? width + 7,
    'line-opacity': 0.48,
    'line-blur': 1.2,
  };
  const linePaint: Record<string, unknown> = {
    'line-color': color,
    'line-width': width,
    'line-opacity': opacity,
  };
  if (extra?.dasharray) {
    glowPaint['line-dasharray'] = extra.dasharray;
    linePaint['line-dasharray'] = extra.dasharray;
  }

  if (!map.getLayer(glowId)) {
    map.addLayer({
      id: glowId,
      type: 'line',
      source: srcId,
      layout: { 'line-cap': lineCap, 'line-join': 'round' },
      paint: glowPaint,
    });
  } else {
    map.setLayoutProperty(glowId, 'line-cap', lineCap);
    for (const [k, v] of Object.entries(glowPaint)) {
      map.setPaintProperty(glowId, k, v);
    }
  }

  if (!map.getLayer(layerId)) {
    map.addLayer({
      id: layerId,
      type: 'line',
      source: srcId,
      layout: { 'line-cap': lineCap, 'line-join': 'round' },
      paint: linePaint,
    });
  } else {
    map.setLayoutProperty(layerId, 'line-cap', lineCap);
    for (const [k, v] of Object.entries(linePaint)) {
      map.setPaintProperty(layerId, k, v);
    }
  }
}

/** Live location pressed: how long to wait for the first bus answer before "none found". */
const FOCUS_GIVE_UP_MS = 20_000;

export function MapCanvas({
  center,
  stops,
  journey,
  userLocation,
  headingDeg = null,
  onStopClick,
  onMapClick,
  fitToJourney,
  fitKey = 0,
  onLocate,
  lineGeometry = null,
  ghostJourneyPolylines = [],
  ghostJourneyIndices,
  onGhostClick,
  vehicles = [],
  approachLines = [],
  activeLegIndex = null,
  followUser = false,
  focusLegIndex = null,
  followZoom = 16,
  onUserPan,
  liveFocus = null,
  liveFocusLoading = false,
  onLiveFocusDone,
  showRideStops = false,
  onVehicleClick,
  vehicleRoute = null,
  recenterKey = 0,
}: MapCanvasProps) {
  const onVehicleClickRef = useRef(onVehicleClick);
  onVehicleClickRef.current = onVehicleClick;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  /** Latest route fit; a newer one cancels the delayed re-fit of an older one. */
  const fitTokenRef = useRef(0);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const vehicleLayerRef = useRef<LiveVehicleLayer | null>(null);
  const onLiveFocusDoneRef = useRef(onLiveFocusDone);
  onLiveFocusDoneRef.current = onLiveFocusDone;
  const tripMarkersRef = useRef<maplibregl.Marker[]>([]);
  const previewMarkersRef = useRef<maplibregl.Marker[]>([]);
  const transferMarkersRef = useRef<maplibregl.Marker[]>([]);
  const youMarkerRef = useRef<maplibregl.Marker | null>(null);
  const onStopClickRef = useRef(onStopClick);
  const onMapClickRef = useRef(onMapClick);
  const onGhostClickRef = useRef(onGhostClick);
  const ghostIndicesRef = useRef(ghostJourneyIndices);
  onGhostClickRef.current = onGhostClick;
  ghostIndicesRef.current = ghostJourneyIndices;
  const onLocateRef = useRef(onLocate);
  const onUserPanRef = useRef(onUserPan);
  const locateControlRef = useRef<LocateFabControl | null>(null);
  const headingRef = useRef(headingDeg);
  /** Tapped ride stop dot (leg index in journey.legs + stop index in rideStops). */
  const [pickedStop, setPickedStop] = useState<{ leg: number; stop: number } | null>(null);
  const pickStopRef = useRef(setPickedStop);
  /** Tapped stop on a live bus's route (index into vehicleRoute.data.stops). */
  const [pickedVStop, setPickedVStop] = useState<number | null>(null);
  const pickVStopRef = useRef(setPickedVStop);
  /** Increments on basemap style reload so journey/ghost layers are redrawn. */
  const [styleEpoch, setStyleEpoch] = useState(0);
  const visibilityCleanupRef = useRef<(() => void) | null>(null);

  // Keep callbacks fresh without re-creating the map.
  onStopClickRef.current = onStopClick;
  onMapClickRef.current = onMapClick;
  onLocateRef.current = onLocate;
  onUserPanRef.current = onUserPan;
  headingRef.current = headingDeg;
  const userLocationRef = useRef(userLocation);
  userLocationRef.current = userLocation;

  /** Locate-button camera: blue dot in the visible band above the sheet. */
  const centerOnUserRef = useRef(() => {});
  centerOnUserRef.current = () => {
    const m = mapRef.current;
    if (!m) return;
    const ll = youMarkerRef.current?.getLngLat();
    const loc = ll ? { lat: ll.lat, lon: ll.lng } : userLocationRef.current;
    if (!loc) return;
    const bearing = headingRef.current;
    m.easeTo({
      center: [loc.lon, loc.lat],
      // Keep the blue dot in the visible band above the half/full sheet.
      offset: visibleTargetOffset(m.getContainer()),
      zoom: Math.max(m.getZoom(), 15),
      bearing: bearing != null && Number.isFinite(bearing) ? bearing : m.getBearing(),
      duration: 550,
    });
    locateControlRef.current?.setActive(true);
  };

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    // Moovit night map: dark vector first, then Carto dark / Google-night raster.
    ensureRtlTextPlugin();
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: DEFAULT_MAP_STYLE_URL,
      center: [center.lon, center.lat],
      zoom: 14,
      attributionControl: false,
      dragRotate: true,
      touchPitch: true,
      pitchWithRotate: false,
    });
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
    map.addControl(
      new maplibregl.NavigationControl({ showCompass: true, showZoom: false, visualizePitch: false }),
      'top-right',
    );
    if (onLocateRef.current) {
      const locate = new LocateFabControl(() => {
        onLocateRef.current?.();
        centerOnUserRef.current();
      });
      locateControlRef.current = locate;
      map.addControl(locate, 'top-right');
    }

    const onStyleReady = () => {
      applyMoovitNightPalette(map);
      applyUprightLabels(map);
      // setStyle() wipes custom sources — bump epoch so journey effects redraw.
      setStyleEpoch((n) => n + 1);
    };
    map.on('style.load', onStyleReady);
    // Back from the background: the GPU context / tiles may have been dropped —
    // redraw the journey, stops and other overlays.
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      map.resize();
      map.triggerRepaint();
      setStyleEpoch((n) => n + 1);
    };
    document.addEventListener('visibilitychange', onVisible);
    // Android drops the WebGL context of a backgrounded app. MapLibre rebuilds
    // its painter but keeps tiles whose GPU buffers died with the old context, so
    // our GeoJSON overlays (route line, stop dots) stayed invisible on return
    // while the basemap recovered as new tiles loaded. Rebuild the style: every
    // source re-tiles, and style.load bumps styleEpoch so overlays redraw.
    map.on('webglcontextrestored', () => {
      map.setStyle(map.getStyle(), { diff: false });
    });
    visibilityCleanupRef.current = () => document.removeEventListener('visibilitychange', onVisible);
    if (styleReady(map)) onStyleReady();

    let basemapFallback: 'dark-vector' | 'carto' | 'google-dark' = 'dark-vector';
    // Once the basemap has rendered, a failed tile is a network blip (e.g. the
    // phone waking from the background), not a dead tile server. Swapping the
    // style then wiped the route line mid-trip.
    let basemapWorked = false;
    map.once('idle', () => {
      basemapWorked = true;
    });
    map.on('error', (e) => {
      if (basemapWorked) return;
      const msg = e.error?.message?.toLowerCase() ?? '';
      if (!msg.includes('failed') && !msg.includes('ajax') && !msg.includes('style')) return;
      if (basemapFallback === 'dark-vector') {
        basemapFallback = 'carto';
        map.setStyle(buildRasterStyle('carto-dark'));
        return;
      }
      if (basemapFallback === 'carto') {
        basemapFallback = 'google-dark';
        map.setStyle(buildRasterStyle('google-dark'));
      }
    });
    map.on('click', (e) => {
      // A tap on a ride stop dot opens its arrival popup.
      const box: [maplibregl.PointLike, maplibregl.PointLike] = [
        [e.point.x - 10, e.point.y - 10],
        [e.point.x + 10, e.point.y + 10],
      ];
      if (map.getLayer(RIDE_STOPS_ID)) {
        const hit = map.queryRenderedFeatures(box, { layers: [RIDE_STOPS_ID] })[0];
        if (hit) {
          const p = hit.properties as { leg: number; stop: number };
          pickStopRef.current({ leg: Number(p.leg), stop: Number(p.stop) });
          return;
        }
      }
      if (map.getLayer(VROUTE_STOPS_ID)) {
        const hit = map.queryRenderedFeatures(box, { layers: [VROUTE_STOPS_ID] })[0];
        if (hit) {
          pickVStopRef.current(Number((hit.properties as { i: number }).i));
          return;
        }
      }
      // A tap near a grey alternative route focuses that route's card.
      const hitLayers = Array.from({ length: 8 }, (_, i) => `journey-ghost-hit-${i}`).filter((id) =>
        map.getLayer(id),
      );
      if (hitLayers.length && onGhostClickRef.current) {
        const hit = map.queryRenderedFeatures(e.point, { layers: hitLayers })[0];
        if (hit) {
          const slot = Number(hit.layer.id.slice('journey-ghost-hit-'.length));
          const index = ghostIndicesRef.current?.[slot];
          if (index != null) {
            onGhostClickRef.current(index);
            return;
          }
        }
      }
      onMapClickRef.current({ lat: e.lngLat.lat, lon: e.lngLat.lng });
    });
    // Detect user-initiated panning (originalEvent is set by touch/mouse, absent on programmatic moves).
    map.on('movestart', (e) => {
      if ((e as unknown as { originalEvent?: Event }).originalEvent) {
        locateControlRef.current?.setActive(false);
        onUserPanRef.current?.();
      }
    });
    mapRef.current = map;
    // ?debugmap exposes the map to end-to-end checks (no effect otherwise).
    if (new URLSearchParams(window.location.search).has('debugmap')) {
      (window as unknown as { __bmiMap?: maplibregl.Map }).__bmiMap = map;
    }

    return () => {
      visibilityCleanupRef.current?.();
      visibilityCleanupRef.current = null;
      map.remove();
      mapRef.current = null;
      locateControlRef.current = null;
      youMarkerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const hasHandler = Boolean(onLocate);
    const existing = locateControlRef.current;
    if (hasHandler && !existing) {
      const locate = new LocateFabControl(() => {
        onLocateRef.current?.();
        centerOnUserRef.current();
      });
      locateControlRef.current = locate;
      map.addControl(locate, 'top-right');
    } else if (!hasHandler && existing) {
      map.removeControl(existing);
      locateControlRef.current = null;
    }
  }, [onLocate]);

  // Stations tab opened: centre on you like the locate button. Wait for the
  // sheet to be laid out so the offset measures the real visible band.
  useEffect(() => {
    if (!recenterKey) return;
    const id = window.setTimeout(() => centerOnUserRef.current(), 120);
    return () => window.clearTimeout(id);
  }, [recenterKey]);

  // Recenter when the app asks for it (respect bottom sheet / chrome).
  // Skip while fitting a planned route — otherwise destination center fights the path.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || fitToJourney || followUser) return;
    map.easeTo({
      center: [center.lon, center.lat],
      offset: visibleTargetOffset(map.getContainer()),
      duration: 500,
    });
  }, [center.lat, center.lon, fitToJourney, followUser]);

  // Stop markers - limit to prevent lag
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    for (const m of markersRef.current) m.remove();
    markersRef.current = [];

    const visibleStops = stops.slice(0, 50);

    for (const stop of visibleStops) {
      const el = document.createElement('button');
      el.className = 'stop-pin';
      el.type = 'button';
      el.setAttribute('aria-label', stop.name);
      el.innerHTML = '<span class="stop-pin__dot"></span>';
      el.addEventListener('click', (ev) => {
        ev.stopPropagation();
        onStopClickRef.current(stop);
      });
      const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
        .setLngLat([stop.lon, stop.lat])
        .addTo(map);
      markersRef.current.push(marker);
    }
  }, [stops]);

  // User location marker — create once, move on GPS updates (do not remount on heading).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !userLocation) {
      youMarkerRef.current?.remove();
      youMarkerRef.current = null;
      return;
    }

    const existing = youMarkerRef.current;
    if (existing) {
      existing.setLngLat([userLocation.lon, userLocation.lat]);
      return;
    }

    const heading = headingRef.current;
    const el = buildYouMarkerElement(heading);
    youMarkerRef.current = new maplibregl.Marker({
      element: el,
      anchor: 'center',
      rotationAlignment: 'map',
      pitchAlignment: 'map',
    })
      .setLngLat([userLocation.lon, userLocation.lat])
      .setRotation(heading != null && Number.isFinite(heading) ? heading : 0)
      .addTo(map);
  }, [userLocation?.lat, userLocation?.lon]);

  // Facing cone — lerp rotation so GPS↔compass handoffs never hard-snap.
  useEffect(() => {
    const marker = youMarkerRef.current;
    if (!marker) return;
    const cone = marker.getElement().querySelector<HTMLElement>('.you-marker__cone');

    if (headingDeg == null || !Number.isFinite(headingDeg)) {
      cone?.setAttribute('hidden', '');
      return;
    }
    cone?.removeAttribute('hidden');

    const target = ((headingDeg % 360) + 360) % 360;
    let current = marker.getRotation();
    if (!Number.isFinite(current)) current = target;
    current = ((current % 360) + 360) % 360;

    let raf = 0;
    const tick = () => {
      const delta = ((target - current + 540) % 360) - 180;
      if (Math.abs(delta) < 0.4) {
        marker.setRotation(target);
        return;
      }
      current = ((current + delta * 0.22) % 360 + 360) % 360;
      marker.setRotation(current);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [headingDeg, userLocation?.lat, userLocation?.lon]);

  // Live bus markers: persistent per vehicle, glide between GPS pings.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!vehicleLayerRef.current) {
      vehicleLayerRef.current = new LiveVehicleLayer(map);
      vehicleLayerRef.current.onSelect = (v) => onVehicleClickRef.current?.(v);
    }
    // Caller (App) already filters to the tracked lines; keep a safety cap.
    vehicleLayerRef.current.update(vehicles.slice(0, 100));
  }, [vehicles]);

  useEffect(
    () => () => {
      vehicleLayerRef.current?.destroy();
      vehicleLayerRef.current = null;
    },
    [],
  );

  // Live location pressed: fly to the nearest tracked buses and make them blink.
  const pendingFocusRef = useRef<(LiveFocusRequest & { since: number }) | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  useEffect(() => {
    if (!liveFocus) return;
    pendingFocusRef.current = {
      key: liveFocus.key,
      near: liveFocus.near,
      preferredKeys: liveFocus.preferredKeys,
      since: Date.now(),
    };
    // Re-check once the first poll has had time to land, even if nothing changed.
    const t = window.setTimeout(() => setFocusTick((n) => n + 1), 2500);
    const t2 = window.setTimeout(() => setFocusTick((n) => n + 1), 9500);
    const t3 = window.setTimeout(() => setFocusTick((n) => n + 1), FOCUS_GIVE_UP_MS + 500);
    return () => {
      window.clearTimeout(t);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
    };
  }, [liveFocus?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const map = mapRef.current;
    const layer = vehicleLayerRef.current;
    const pending = pendingFocusRef.current;
    if (!map || !pending) return;
    const positions = layer?.positions() ?? [];
    if (!positions.length) {
      // First poll may still be in flight (a slow phone network can take 10 s+):
      // wait for its answer, and only give up early once it came back empty.
      const waited = Date.now() - pending.since;
      if (waited > FOCUS_GIVE_UP_MS || (waited > 2000 && !liveFocusLoading)) {
        pendingFocusRef.current = null;
        onLiveFocusDoneRef.current?.(0);
      }
      return;
    }
    pendingFocusRef.current = null;
    let preferIds: Set<string> | undefined;
    if (pending.preferredKeys?.length) {
      const preferred = toPreferredKeySet(pending.preferredKeys);
      preferIds = new Set(
        vehicles.filter((v) => vehicleMatchesPreferred(v, preferred)).map((v) => v.vehicleId),
      );
    }
    const picked = pickSpotlight(positions, pending.near, { preferIds });
    layer?.spotlight(picked.map((p) => p.id));
    const pts = picked.map((p) => [p.lon, p.lat] as [number, number]);
    if (pending.near) pts.push([pending.near.lon, pending.near.lat]);
    let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
    for (const [lon, lat] of pts) {
      minLon = Math.min(minLon, lon);
      maxLon = Math.max(maxLon, lon);
      minLat = Math.min(minLat, lat);
      maxLat = Math.max(maxLat, lat);
    }
    const pad = getOverlayCameraPadding(map.getContainer());
    map.fitBounds(
      [
        [minLon, minLat],
        [maxLon, maxLat],
      ],
      {
        padding: {
          top: Math.max(pad.top, 80) + 24,
          bottom: Math.max(pad.bottom, 160) + 24,
          left: Math.max(pad.left, 48),
          right: Math.max(pad.right, 48),
        },
        maxZoom: 16,
        duration: 900,
      },
    );
    onLiveFocusDoneRef.current?.(picked.length);
  }, [vehicles, liveFocus?.key, liveFocusLoading, focusTick]);

  // Selected line geometry (Lines tab).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const srcId = 'selected-line';

    const draw = () => {
      if (map.getLayer(`${srcId}-glow`)) map.removeLayer(`${srcId}-glow`);
      if (map.getLayer(srcId)) map.removeLayer(srcId);
      if (map.getSource(srcId)) map.removeSource(srcId);
      if (!lineGeometry || lineGeometry.length < 2) return;
      const coords = lineGeometry.map(([lat, lon]) => [lon, lat] as [number, number]);
      map.addSource(srcId, {
        type: 'geojson',
        data: {
          type: 'Feature',
          properties: {},
          geometry: { type: 'LineString', coordinates: coords },
        },
      });
      upsertGlowLineLayer(map, srcId, srcId, '#3b93f7', 6, 1);
      let minLon = 180,
        minLat = 90,
        maxLon = -180,
        maxLat = -90;
      for (const [lon, lat] of coords) {
        minLon = Math.min(minLon, lon);
        maxLon = Math.max(maxLon, lon);
        minLat = Math.min(minLat, lat);
        maxLat = Math.max(maxLat, lat);
      }
      map.fitBounds(
        [
          [minLon, minLat],
          [maxLon, maxLat],
        ],
        { padding: { top: 96, bottom: 320, left: 40, right: 40 }, maxZoom: 14, duration: 600 }
      );
    };

    return whenStyleReady(map, draw);
  }, [lineGeometry, styleEpoch]);

  // Non-selected journey alternatives (comparison overlay).
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const draw = () => {
      for (let i = 0; i < 8; i++) {
        const srcId = `journey-ghost-${i}`;
        if (map.getLayer(`journey-ghost-hit-${i}`)) map.removeLayer(`journey-ghost-hit-${i}`);
        if (map.getLayer(srcId)) map.removeLayer(srcId);
        if (map.getSource(srcId)) map.removeSource(srcId);
      }

      ghostJourneyPolylines.slice(0, 8).forEach((geometry, i) => {
        if (geometry.length < 2) return;
        const srcId = `journey-ghost-${i}`;
        const coords = geometry.map(([lat, lon]) => [lon, lat] as [number, number]);
        map.addSource(srcId, { type: 'geojson', data: lineFc(coords) });
        map.addLayer({
          id: srcId,
          type: 'line',
          source: srcId,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': '#9aa3b2',
            'line-width': 4,
            'line-opacity': 0.55,
          },
        });
        // Wide invisible twin so a finger can hit the thin grey line.
        map.addLayer({
          id: `journey-ghost-hit-${i}`,
          type: 'line',
          source: srcId,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#000', 'line-width': 24, 'line-opacity': 0 },
        });
      });
    };

    return whenStyleReady(map, draw);
  }, [ghostJourneyPolylines, styleEpoch]);

  // Where the bus comes from before the boarding stop, so approaching live buses
  // sit on a visible line instead of floating beside the route.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const srcId = 'journey-approach';
    const draw = () => {
      const fc: GeoJSON.FeatureCollection = {
        type: 'FeatureCollection',
        features: approachLines
          .filter((c) => c.length >= 2)
          .map((c) => ({
            type: 'Feature' as const,
            properties: {},
            geometry: {
              type: 'LineString' as const,
              coordinates: c.map(([lat, lon]) => [lon, lat]),
            },
          })),
      };
      const src = map.getSource(srcId) as maplibregl.GeoJSONSource | undefined;
      if (src) {
        src.setData(fc);
        return;
      }
      if (!fc.features.length) return;
      map.addSource(srcId, { type: 'geojson', data: fc });
      const beforeId = map
        .getStyle()
        .layers?.find((l) => l.id.startsWith('journey-') && l.id !== srcId)?.id;
      map.addLayer(
        {
          id: srcId,
          type: 'line',
          source: srcId,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#4db6ac', 'line-width': 4, 'line-opacity': 0.38 },
        },
        beforeId,
      );
    };
    return whenStyleReady(map, draw);
  }, [approachLines, styleEpoch]);

  // Journey geometry: one line per transit leg, dashed for walking.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const draw = () => {
      // Remove previous journey layers/sources.
      for (const id of [
        'journey-walk',
        'journey-walk-glow',
        'journey-transit-0',
        'journey-transit-0-glow',
        'journey-transit-1',
        'journey-transit-1-glow',
        'journey-transit-2',
        'journey-transit-2-glow',
        'journey-transit-3',
        'journey-transit-3-glow',
      ]) {
        if (map.getLayer(id)) map.removeLayer(id);
        if (map.getSource(id)) map.removeSource(id);
      }

      if (!journey) return;

      // Collect every walk segment into one FeatureCollection so access,
      // transfer, and egress walks all stay visible as dashed paths.
      const walkFeatures: GeoJSON.Feature[] = [];
      let transitIdx = 0;
      const legColors = journeyLegColors(journey.legs);
      for (const [legIdx, leg] of journey.legs.entries()) {
        let coords: [number, number][] = [];
        if (leg.mode === 'walk') {
          if (leg.geometry && leg.geometry.length >= 2) {
            // Walk geometry stored as [lat, lon] to match transit convention; MapLibre needs [lon, lat].
            coords = leg.geometry.map(([lat, lon]) => [lon, lat] as [number, number]);
          } else if (leg.from && leg.to) {
            coords = [[leg.from.lon, leg.from.lat], [leg.to.lon, leg.to.lat]];
          }
          if (coords.length >= 2) {
            walkFeatures.push({
              type: 'Feature',
              properties: {},
              geometry: { type: 'LineString', coordinates: coords },
            });
          }
          continue;
        }

        // Transit legs: server geometry is always [lat, lon] — MapLibre needs [lon, lat].
        coords = (leg.geometry ?? []).map(([lat, lon]) => [lon, lat] as [number, number]);
        if (coords.length < 2) continue;

        const srcId = `journey-transit-${transitIdx % 4}`;
        if (!map.getSource(srcId)) {
          map.addSource(srcId, { type: 'geojson', data: emptyFc() });
        }
        const layerId = srcId;
        // Each ride in its operator's colour; a repeated colour gets another shade.
        const color = legColors[legIdx] ?? lineDisplayColor(leg.route);
        (map.getSource(srcId) as maplibregl.GeoJSONSource).setData(lineFc(coords));
        upsertGlowLineLayer(map, layerId, srcId, color, 7, 1);
        transitIdx++;
      }

      if (walkFeatures.length > 0) {
        const srcId = 'journey-walk';
        const walkFc: GeoJSON.FeatureCollection = {
          type: 'FeatureCollection',
          features: walkFeatures,
        };
        if (!map.getSource(srcId)) {
          map.addSource(srcId, { type: 'geojson', data: walkFc });
        } else {
          (map.getSource(srcId) as maplibregl.GeoJSONSource).setData(walkFc);
        }
        // Dotted/dashed footpath — distinct from solid transit lines.
        upsertGlowLineLayer(map, srcId, srcId, '#94a0b0', 3.5, 0.9, {
          dasharray: [1.2, 2.2],
          underColor: '#0c0e12',
          underWidth: 8,
          lineCap: 'butt',
        });
      }
      if (map.getLayer(RIDE_STOPS_ID)) map.moveLayer(RIDE_STOPS_ID);

      if (fitToJourney) {
        const all: [number, number][] = [];
        for (const leg of journey.legs) {
          if (leg.mode === 'transit') {
            all.push(...(leg.geometry ?? []).map(([lat, lon]) => [lon, lat] as [number, number]));
          } else if (leg.mode === 'walk') {
            if (leg.geometry?.length) {
              all.push(...leg.geometry.map(([lat, lon]) => [lon, lat] as [number, number]));
            } else if (leg.from && leg.to) {
              all.push([leg.from.lon, leg.from.lat], [leg.to.lon, leg.to.lat]);
            }
          }
        }
        // Endpoints alone often miss the transit line's own path, and fitting to
        // a straight origin-to-destination box pulls the camera far out. Fitting
        // to the actual geometry keeps the view tight around the route.
        if (all.length > 1) {
          let minLon = 180,
            minLat = 90,
            maxLon = -180,
            maxLat = -90;
          for (const [lon, lat] of all) {
            minLon = Math.min(minLon, lon);
            maxLon = Math.max(maxLon, lon);
            minLat = Math.min(minLat, lat);
            maxLat = Math.max(maxLat, lat);
          }
          const bounds: LngLatBoundsLike = [
            [minLon, minLat],
            [maxLon, maxLat],
          ];
          const sidePad = 36;
          // Defer one frame so a newly opened peek/half sheet is in the DOM for padding.
          const fit = (duration: number): number => {
            const pad = getOverlayCameraPadding(map.getContainer());
            // Short visible band (sheet raised): don't spend it on a big top margin.
            const band = map.getContainer().clientHeight - pad.bottom;
            map.fitBounds(bounds, {
              padding: {
                top: Math.max(pad.top, band < 260 ? 20 : 72),
                bottom: Math.max(pad.bottom, 160),
                left: Math.max(pad.left, sidePad),
                right: Math.max(pad.right, sidePad),
              },
              maxZoom: 15,
              duration,
            });
            return pad.bottom;
          };
          const token = ++fitTokenRef.current;
          requestAnimationFrame(() => {
            if (!mapRef.current || token !== fitTokenRef.current) return;
            const measured = fit(700);
            // Opening the route from the results list swaps a tall sheet for a low one,
            // and the first measure still saw the tall one: the route was squeezed into
            // a sliver and the map showed half the country. Fit again once it settled.
            window.setTimeout(() => {
              if (!mapRef.current || token !== fitTokenRef.current) return;
              const now = getOverlayCameraPadding(map.getContainer()).bottom;
              if (Math.abs(now - measured) > 40) fit(500);
            }, 520);
          });
        }
      }
    };

    return whenStyleReady(map, draw);
  }, [journey, fitToJourney, fitKey, styleEpoch]);

  // Pre-start route preview: origin + destination pins (board/alight take over after Start).
  useEffect(() => {
    const map = mapRef.current;
    for (const m of previewMarkersRef.current) m.remove();
    previewMarkersRef.current = [];
    if (!map || !journey || activeLegIndex != null) return;

    const ends = journeyEndpoints(journey);
    if (!ends) return;

    const startEl = document.createElement('div');
    startEl.className = 'journey-end-pin journey-end-pin--start';
    startEl.setAttribute('aria-label', t('Trip start'));
    previewMarkersRef.current.push(
      new maplibregl.Marker({ element: startEl, anchor: 'center' })
        .setLngLat([ends.start.lon, ends.start.lat])
        .addTo(map)
    );

    const endEl = document.createElement('div');
    endEl.className = 'journey-end-pin journey-end-pin--end';
    endEl.setAttribute('aria-label', t('Trip end'));
    previewMarkersRef.current.push(
      new maplibregl.Marker({ element: endEl, anchor: 'bottom' })
        .setLngLat([ends.end.lon, ends.end.lat])
        .addTo(map)
    );
  }, [journey, activeLegIndex, styleEpoch]);

  // Transfer points: a ring a bit bigger than a stop dot where you get off (and where
  // you board, when you walk between them). During a trip only changes still ahead show.
  useEffect(() => {
    const map = mapRef.current;
    for (const m of transferMarkersRef.current) m.remove();
    transferMarkersRef.current = [];
    if (!map || !journey) return;

    const colors = journeyLegColors(journey.legs);
    const colorOf = (i: number) => {
      const leg = journey.legs[i];
      return colors[i] ?? (leg?.mode === 'transit' ? lineDisplayColor(leg.route) : '#4db6ac');
    };
    const add = (el: HTMLElement, lon: number, lat: number) => {
      transferMarkersRef.current.push(
        new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([lon, lat]).addTo(map)
      );
    };

    for (const x of journeyTransfers(journey.legs)) {
      if (activeLegIndex != null && x.toLegIndex <= activeLegIndex) continue;

      const ring = document.createElement('div');
      ring.className = 'journey-transfer-pin__ring';
      ring.style.borderColor = colorOf(x.fromLegIndex);
      ring.setAttribute('aria-label', t('Transfer at {name}', { name: x.alight.name }));
      add(ring, x.alight.lon, x.alight.lat);

      if (!x.sameSpot) {
        const boardRing = document.createElement('div');
        boardRing.className = 'journey-transfer-pin__ring journey-transfer-pin__ring--board';
        boardRing.style.borderColor = colorOf(x.toLegIndex);
        add(boardRing, x.board.lon, x.board.lat);
      }
    }
  }, [journey, activeLegIndex, styleEpoch]);

  // Follow user: in trip mode, smoothly pan to GPS position on every update.
  useEffect(() => {
    if (!followUser || !userLocation) return;
    const map = mapRef.current;
    if (!map) return;
    map.easeTo({
      center: [userLocation.lon, userLocation.lat],
      offset: visibleTargetOffset(map.getContainer()),
      zoom: followZoom,
      duration: 300,
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followUser, followZoom, userLocation?.lat, userLocation?.lon]);

  // Pager-driven leg focus: when user pages to a different leg during an active trip,
  // one-shot fitBounds to that leg's geometry so they can preview it on the map.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || focusLegIndex == null || !journey) return;
    const leg = journey.legs[focusLegIndex];
    if (!leg) return;

    const coords: [number, number][] = [];
    if (leg.mode === 'walk') {
      if (leg.geometry && leg.geometry.length >= 2) {
        coords.push(...leg.geometry.map(([lat, lon]) => [lon, lat] as [number, number]));
      } else if (leg.from && leg.to) {
        coords.push([leg.from.lon, leg.from.lat], [leg.to.lon, leg.to.lat]);
      }
    } else {
      coords.push(...(leg.geometry ?? []).map(([lat, lon]) => [lon, lat] as [number, number]));
    }
    if (coords.length < 2) return;

    let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
    for (const [lon, lat] of coords) {
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    const fitOrEase = () => {
      map.fitBounds(
        [[minLon, minLat], [maxLon, maxLat]],
        { padding: { top: 100, bottom: 340, left: 40, right: 40 }, maxZoom: 16, duration: 600 }
      );
    };
    return whenStyleReady(map, fitOrEase);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusLegIndex, journey]);

  // Trip mode: pulsing board / alight markers for the active transit leg.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    for (const m of tripMarkersRef.current) m.remove();
    tripMarkersRef.current = [];

    if (activeLegIndex == null || !journey) return;
    const leg = journey.legs[activeLegIndex];
    if (!leg || leg.mode !== 'transit') return;

    const boardEl = document.createElement('div');
    boardEl.className = 'trip-board-pin trip-board-pin--pulse';
    tripMarkersRef.current.push(
      new maplibregl.Marker({ element: boardEl, anchor: 'center' })
        .setLngLat([leg.from.lon, leg.from.lat])
        .addTo(map)
    );

    const alightEl = document.createElement('div');
    alightEl.className = 'trip-alight-pin trip-alight-pin--pulse';
    tripMarkersRef.current.push(
      new maplibregl.Marker({ element: alightEl, anchor: 'center' })
        .setLngLat([leg.to.lon, leg.to.lat])
        .addTo(map)
    );
  }, [activeLegIndex, journey]);

  // Trip mode: dim non-active journey layers.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !journey) return;

    const apply = () => {
      if (activeLegIndex == null) {
        // Restore full opacity for all layers.
        if (map.getLayer('journey-walk')) {
          map.setPaintProperty('journey-walk', 'line-opacity', 0.82);
          if (map.getLayer('journey-walk-glow'))
            map.setPaintProperty('journey-walk-glow', 'line-opacity', 0.48);
        }
        for (let i = 0; i < 4; i++) {
          const id = `journey-transit-${i}`;
          if (map.getLayer(id)) {
            map.setPaintProperty(id, 'line-opacity', 1);
            if (map.getLayer(`${id}-glow`))
              map.setPaintProperty(`${id}-glow`, 'line-opacity', 0.48);
          }
        }
        return;
      }

      const activeIsWalk = journey.legs[activeLegIndex]?.mode === 'walk';

      if (map.getLayer('journey-walk')) {
        const op = activeIsWalk ? 0.82 : 0.15;
        map.setPaintProperty('journey-walk', 'line-opacity', op);
        if (map.getLayer('journey-walk-glow'))
          map.setPaintProperty('journey-walk-glow', 'line-opacity', activeIsWalk ? 0.48 : 0.06);
      }

      let transitIdx = 0;
      for (let i = 0; i < journey.legs.length; i++) {
        if (journey.legs[i].mode !== 'transit') continue;
        const layerId = `journey-transit-${transitIdx % 4}`;
        const isActive = i === activeLegIndex;
        if (map.getLayer(layerId)) {
          map.setPaintProperty(layerId, 'line-opacity', isActive ? 1 : 0.18);
          if (map.getLayer(`${layerId}-glow`))
            map.setPaintProperty(`${layerId}-glow`, 'line-opacity', isActive ? 0.48 : 0.06);
        }
        transitIdx++;
      }
    };

    return whenStyleReady(map, apply);
  }, [activeLegIndex, journey, styleEpoch, fitKey]);

  // Ride stops: one small dot per stop the bus calls at (board, every middle stop, alight).
  const stopsByLeg = useMemo(() => {
    const out = new Map<number, RideStop[]>();
    if (!journey || !showRideStops) return out;
    journey.legs.forEach((leg, i) => {
      if (leg.mode === 'transit') out.set(i, rideStops(leg));
    });
    return out;
  }, [journey, showRideStops]);

  useEffect(() => setPickedStop(null), [journey, showRideStops]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const draw = () => {
      const features: GeoJSON.Feature[] = [];
      const legColors = journey ? journeyLegColors(journey.legs) : [];
      for (const [legIdx, stops] of stopsByLeg) {
        const leg = journey?.legs[legIdx];
        if (!leg || leg.mode !== 'transit') continue;
        // During a trip only the current and coming rides matter.
        if (activeLegIndex != null && legIdx < activeLegIndex) continue;
        const color = legColors[legIdx] ?? lineDisplayColor(leg.route);
        stops.forEach((s, i) => {
          features.push({
            type: 'Feature',
            properties: { leg: legIdx, stop: i, end: s.kind === 'middle' ? 0 : 1, color },
            geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
          });
        });
      }
      const fc: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features };
      const src = map.getSource(RIDE_STOPS_ID) as maplibregl.GeoJSONSource | undefined;
      if (src) src.setData(fc);
      else map.addSource(RIDE_STOPS_ID, { type: 'geojson', data: fc });
      if (!map.getLayer(RIDE_STOPS_ID)) {
        map.addLayer({
          id: RIDE_STOPS_ID,
          type: 'circle',
          source: RIDE_STOPS_ID,
          paint: {
            'circle-radius': [
              'interpolate', ['linear'], ['zoom'],
              11, ['case', ['==', ['get', 'end'], 1], 3.5, 2],
              15, ['case', ['==', ['get', 'end'], 1], 6.5, 4.5],
              18, ['case', ['==', ['get', 'end'], 1], 8, 6],
            ],
            'circle-color': '#0c0e12',
            'circle-stroke-color': ['get', 'color'],
            'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 11, 1.2, 15, 2.2],
          },
        });
        const enter = () => (map.getCanvas().style.cursor = 'pointer');
        const leave = () => (map.getCanvas().style.cursor = '');
        map.on('mouseenter', RIDE_STOPS_ID, enter);
        map.on('mouseleave', RIDE_STOPS_ID, leave);
      }
      // Dots sit above the route lines (which are redrawn on every journey change).
      map.moveLayer(RIDE_STOPS_ID);
    };
    // 'load' has long fired by the time a route opens; wait for the next idle instead.
    return whenStyleReady(map, draw);
  }, [stopsByLeg, journey, activeLegIndex, styleEpoch, fitKey]);

  // A tapped live bus's route: grey where it has been, coloured ahead, stop dots.
  const vrouteKey = vehicleRoute ? `${vehicleRoute.vehicleId}|${vehicleRoute.data.lineId}` : '';
  useEffect(() => setPickedVStop(null), [vrouteKey]);
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const ids = ['vroute-traveled', 'vroute-ahead', VROUTE_STOPS_ID];
    const draw = () => {
      for (const id of ['vroute-ahead-glow', ...ids]) {
        if (map.getLayer(id)) map.removeLayer(id);
      }
      for (const id of ids) if (map.getSource(id)) map.removeSource(id);
      if (!vehicleRoute) return;
      const { data } = vehicleRoute;
      const toLngLat = (c: [number, number][]) => c.map(([lat, lon]) => [lon, lat] as [number, number]);
      const color = lineDisplayColor(data.line);
      if (data.traveled.length >= 2) {
        map.addSource('vroute-traveled', { type: 'geojson', data: lineFc(toLngLat(data.traveled)) });
        map.addLayer({
          id: 'vroute-traveled',
          type: 'line',
          source: 'vroute-traveled',
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#8a93a1', 'line-width': 5, 'line-opacity': 0.75 },
        });
      }
      if (data.ahead.length >= 2) {
        map.addSource('vroute-ahead', { type: 'geojson', data: lineFc(toLngLat(data.ahead)) });
        upsertGlowLineLayer(map, 'vroute-ahead', 'vroute-ahead', color, 6, 1);
      }
      map.addSource(VROUTE_STOPS_ID, {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: data.stops.map((s, i) => ({
            type: 'Feature' as const,
            properties: { i, passed: s.passed ? 1 : 0 },
            geometry: { type: 'Point' as const, coordinates: [s.lon, s.lat] },
          })),
        },
      });
      map.addLayer({
        id: VROUTE_STOPS_ID,
        type: 'circle',
        source: VROUTE_STOPS_ID,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 2, 15, 4.5, 18, 6],
          'circle-color': '#0c0e12',
          'circle-stroke-color': ['case', ['==', ['get', 'passed'], 1], '#8a93a1', color],
          'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 11, 1.2, 15, 2.2],
        },
      });
    };
    return whenStyleReady(map, draw);
  }, [vehicleRoute, styleEpoch]);

  // Frame the whole route once when a bus is picked (not on every refresh).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !vehicleRoute) return;
    const pts = [...vehicleRoute.data.traveled, ...vehicleRoute.data.ahead];
    if (pts.length < 2) return;
    let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
    for (const [lat, lon] of pts) {
      minLon = Math.min(minLon, lon);
      maxLon = Math.max(maxLon, lon);
      minLat = Math.min(minLat, lat);
      maxLat = Math.max(maxLat, lat);
    }
    // Wait for the sheet to settle lower so the padding measures the real map band.
    const id = window.setTimeout(() => {
      const pad = getOverlayCameraPadding(map.getContainer());
      map.fitBounds(
        [[minLon, minLat], [maxLon, maxLat]],
        {
          padding: {
            // Room for the "Showing line" card at the top.
            top: Math.max(pad.top, 130),
            bottom: Math.max(pad.bottom, 120) + 8,
            left: Math.max(pad.left, 36),
            right: Math.max(pad.right, 36),
          },
          maxZoom: 15,
          duration: 700,
        },
      );
    }, 380);
    return () => window.clearTimeout(id);
  }, [vrouteKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Popup for the tapped stop; its body is React (portal) so it polls live ETAs.
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const [popupEl, setPopupEl] = useState<HTMLDivElement | null>(null);
  const picked = pickedStop ? stopsByLeg.get(pickedStop.leg)?.[pickedStop.stop] ?? null : null;
  const pickedLeg = pickedStop ? journey?.legs[pickedStop.leg] : undefined;
  const pickedV = pickedVStop != null ? vehicleRoute?.data.stops[pickedVStop] ?? null : null;
  const popupAt = picked ?? pickedV;
  const popupKey = popupAt ? `${popupAt.lat},${popupAt.lon}` : '';
  // Bring a tapped stop into the clear part of the map so its popup isn't under the
  // card or the top bar (route stop dots and a live bus's stops alike).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !popupAt) return;
    const [ox, oy] = visibleTargetOffset(map.getContainer());
    map.easeTo({
      center: [popupAt.lon, popupAt.lat],
      // Below the band's middle: the popup opens above the stop.
      offset: [ox, oy + 90],
      duration: 400,
    });
  }, [popupKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const map = mapRef.current;
    popupRef.current?.remove();
    popupRef.current = null;
    setPopupEl(null);
    if (!map || !popupAt) return;
    const el = document.createElement('div');
    const popup = new maplibregl.Popup({
      className: 'ride-stop-popup',
      // The card draws its own (bigger, non-overlapping) close button.
      closeButton: false,
      closeOnClick: false,
      offset: 12,
      maxWidth: '280px',
    })
      .setLngLat([popupAt.lon, popupAt.lat])
      .setDOMContent(el)
      .addTo(map);
    popup.on('close', () => {
      if (popupRef.current !== popup) return;
      setPickedStop(null);
      setPickedVStop(null);
    });
    popupRef.current = popup;
    setPopupEl(el);
    return () => {
      if (popupRef.current === popup) popupRef.current = null;
      popup.remove();
    };
  }, [popupKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const closePopup = () => popupRef.current?.remove();
  // "All arrivals at this stop": close the popup and open the stop's board.
  const openPopupStop = (s: { id: string; name: string; lat: number; lon: number; code?: string }) =>
    /^(board|alight)-/.test(s.id)
      ? undefined
      : () => {
          closePopup();
          onStopClickRef.current({ id: s.id, name: s.name, lat: s.lat, lon: s.lon, code: s.code });
        };

  return (
    <>
      <div ref={containerRef} className="map-canvas" />
      {popupEl && picked && pickedLeg?.mode === 'transit'
        ? createPortal(
            <RideStopPopup leg={pickedLeg} stop={picked} onClose={closePopup} onOpenStop={openPopupStop(picked)} />,
            popupEl,
          )
        : null}
      {popupEl && !picked && pickedV && vehicleRoute
        ? createPortal(
            <VehicleStopPopup
              route={vehicleRoute.data}
              stop={pickedV}
              vehicleId={vehicleRoute.vehicleId}
              onClose={closePopup}
              onOpenStop={openPopupStop(pickedV)}
            />,
            popupEl,
          )
        : null}
    </>
  );
}

/**
 * Layers can be added once the style JSON is in — tiles may still be loading.
 * isStyleLoaded() also waits for every tile, which during live navigation (the
 * camera follows the rider every second) is rarely true, so draws were
 * postponed indefinitely.
 */
function styleReady(map: maplibregl.Map): boolean {
  const style = (map as unknown as { style?: { _loaded?: boolean } }).style;
  return style?._loaded === true || Boolean(map.isStyleLoaded());
}

/**
 * Run `fn` now if the style is ready, else on the next moment it is.
 * Not `once('load')`: 'load' fires only once per map, so after the app comes
 * back from the background (tiles reloading) or a basemap fallback a deferred
 * draw waited forever and the journey line vanished. Returns a cancel for
 * effect cleanup so a stale draw can't land after a newer one.
 */
function whenStyleReady(map: maplibregl.Map, fn: () => void): () => void {
  if (styleReady(map)) {
    fn();
    return () => {};
  }
  let done = false;
  const run = () => {
    if (done || !styleReady(map)) return;
    done = true;
    stop();
    fn();
  };
  const stop = () => {
    map.off('idle', run);
    map.off('styledata', run);
    map.off('sourcedata', run);
  };
  map.on('idle', run);
  map.on('styledata', run);
  map.on('sourcedata', run);
  return () => {
    done = true;
    stop();
  };
}

function emptyFc(): GeoJSON.FeatureCollection {
  return { type: 'FeatureCollection', features: [] };
}

function lineFc(coords: [number, number][]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } }],
  };
}
