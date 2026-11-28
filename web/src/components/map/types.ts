import type { LatLon } from '../../types';

/** One-shot Live location press: fly + blink nearest relevant buses. */
export interface LiveFocusRequest {
  key: number;
  /** Anchor for "nearest" (boarding stop, user GPS, …). */
  near: LatLon | null;
  /**
   * When set, only buses matching these line keys are spotlighted
   * (e.g. the next journey leg + clamped alternatives). Falls back to any
   * on-screen bus if none of those lines are reporting yet.
   */
  preferredKeys?: string[];
}

export interface SpotlightPosition {
  id: string;
  lat: number;
  lon: number;
}

export interface PickSpotlightOptions {
  max?: number;
  maxKm?: number;
  /** Prefer this subset of vehicle ids (journey next-line buses). */
  preferIds?: ReadonlySet<string>;
}
