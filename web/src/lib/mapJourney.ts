/**
 * Which journey the map draws (route trail, ride stops, transfer pins, live-bus
 * snapping).
 *
 * While Live Directions is open the map must show the *running trip*, not
 * whatever the planner happens to hold. The planner's selected journey only
 * equals the trip's journey while the results list it came from is still alive;
 * it is gone (or a different search) after:
 *   - minimising to the floating chip, leaving results (Back clears the plan),
 *     and expanding the chip again;
 *   - restoring a minimised trip after a reload (nothing was planned yet);
 *   - a trip started from a line page ("ride this line" never touches the plan);
 *   - Switch / corridor changes, which swap the trip's itinerary.
 */

import type { Journey } from '../types';

export interface MapJourneyInput {
  /** Full Live Directions is on screen (a trip is running and not minimised). */
  tripLive: boolean;
  /** The running trip's itinerary, if any. */
  tripJourney: Journey | null | undefined;
  /** Directions tab is the active one. */
  onDirectionsTab: boolean;
  /** The planner's selected itinerary (results / route preview). */
  plannedJourney: Journey | null;
}

export function pickMapJourney({
  tripLive,
  tripJourney,
  onDirectionsTab,
  plannedJourney,
}: MapJourneyInput): Journey | null {
  if (tripLive && tripJourney) return tripJourney;
  return onDirectionsTab ? plannedJourney : null;
}
