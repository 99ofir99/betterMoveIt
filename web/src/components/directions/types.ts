import type { Journey, Leg, RouteInfo, TransitLeg, WalkLeg } from '../../types';
import type { LeaveEtaEntry } from '../../lib/boardingEta';
import type { LineOption } from '../../lib/lineOptions';

export interface DirectionsSheetProps {
  journey: Journey;
  /** Moovit alternative lines per transit-leg index (from journey clamping). */
  transitAlternatives?: RouteInfo[][];
  /** Per transit slot: each bundled line separately (empty = one line, no Switch). */
  lineOptions?: LineOption[][];
  /** Rider picked another line for a ride: show that itinerary instead. */
  onPickLine?: (slot: number, journey: Journey) => void;
  /**
   * When true, overlay live stop-board ETAs on transit legs.
   * Leave-at / arrive-by must be false so planned RAPTOR clocks are shown.
   */
  departNow?: boolean;
  onEarlier: () => void;
  onLater: () => void;
  /** Earlier / Later still looking for the next trip (-1 / 1), else null. */
  shiftBusy?: -1 | 1 | null;
  onStartTrip: () => void;
  onToggleLiveBuses?: () => void;
  liveBusesActive?: boolean;
  /** Live buses of this trip's lines now on the map (badge on the pill). */
  liveBusCount?: number;
  onShare?: () => void;
  onStopClick: (stopId: string) => void;
  /** Called when the star is toggled (`next` = new saved state). */
  onFavorite?: (next: boolean) => void;
}

export interface DirectionsSummaryProps {
  durationSec: number;
  /** Day the trip arrives ("Tomorrow", a weekday), '' when soon today. */
  dayLabel?: string;
  arrivalSeconds: number;
  /** Optional formatted fare (e.g. `₪16.00`) — omitted when the journey has none. */
  fare?: string;
  saved: boolean;
  onToggleSaved: () => void;
}

export interface RouteSequenceProps {
  legs: Leg[];
  /** Alternative lines per transit-leg index; omitted = primary route only. */
  transitAlternatives?: RouteInfo[][];
}

export interface ShiftStripProps {
  departSeconds?: number;
  /** Day the trip leaves ("Tomorrow", a weekday), '' when soon today. */
  dayLabel?: string;
  arrivalSeconds?: number;
  /** Text in the middle instead of the trip's times (empty results: the searched time). */
  label?: string;
  /** Which button is waiting for the next trip (-1 Earlier, 1 Later). */
  busy?: -1 | 1 | null;
  onEarlier: () => void;
  onLater: () => void;
}

export interface ItineraryTimelineProps {
  journey: Journey;
  /** Alternative lines per transit-leg index (from Moovit clamping). */
  transitAlternatives?: RouteInfo[][];
  /** Live board overlay only for "Depart now" (see DirectionsSheetProps). */
  departNow?: boolean;
  onStopClick: (stopId: string) => void;
  lineOptions?: LineOption[][];
  onPickLine?: (slot: number, journey: Journey) => void;
}

export interface DirectionsActionBarProps {
  onStartTrip: () => void;
  onToggleLiveBuses?: () => void;
  liveBusesActive?: boolean;
  /** Live buses of this trip's lines now on the map (badge on the pill). */
  liveBusCount?: number;
  onShare?: () => void;
}

export type ItineraryNodeKind = 'origin' | 'walk' | 'transit' | 'destination';

export interface ItineraryRowProps {
  node: ItineraryNodeKind;
  /** Style of the connector drawn below the node (`none` for the last row). */
  connector: 'solid' | 'dotted' | 'none';
  /** Destination is the saved Home / Work: show that place's icon instead of the pin. */
  place?: 'home' | 'work' | null;
  children: import('react').ReactNode;
}

export interface ItineraryTransitRowProps {
  leg: TransitLeg;
  /** Hide the boarding-stop button when the origin row already shows it. */
  hideBoardStop: boolean;
  onStopClick: (stopId: string) => void;
  /** Next ride when you get off this one to change lines (highlights the alighting stop). */
  transferTo?: { route: RouteInfo; walkM: number };
  /**
   * All clamped alternative routes for this transit slot (including primary).
   * When length > 1, the row shows slash-joined badges + a user tip.
   */
  alternatives?: RouteInfo[];
  /** Live board overlay only for "Depart now". */
  departNow?: boolean;
  /** Each bundled line separately (Moovit Switch); empty/undefined = one line. */
  lineOptions?: LineOption[];
  onPickLine?: (journey: Journey) => void;
}

export interface ItineraryWalkRowProps {
  leg: WalkLeg;
}

export interface TransitLegEtaBadgeProps {
  eta: LeaveEtaEntry;
}
