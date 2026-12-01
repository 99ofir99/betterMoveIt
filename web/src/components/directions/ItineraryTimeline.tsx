/** Vertical itinerary (Moovit style): orange origin ring, white track, leg rows, destination. */

import { displayPlaceLabel, placeKindOf } from '../../lib/placeLabel';
import type { Journey, Leg, TransitLeg } from '../../types';
import { nextLineOption, type LineOption } from '../../lib/lineOptions';
import { corridorRouteKey } from '../../lib/corridorLine';
import { lineLabel } from '../common/bundledLineLabel';
import { formatClock12h, formatDistance, formatDuration } from '../../lib/format';
import { transitDestinationLabel } from '../../lib/railLabel';
import { BundledLineBadge } from '../common/BundledLineBadge';
import { SwipeRail } from '../common/SwipeRail';
import { ItineraryRow } from './ItineraryRow';
import { TransitLegEtaBadge } from './TransitLegEtaBadge';
import { ArrivalEta } from '../shared/ArrivalEta';
import { useTransitLegEta } from './useTransitLegEta';
import type {
  ItineraryTimelineProps,
  ItineraryTransitRowProps,
  ItineraryWalkRowProps,
} from './types';
import { t } from '../../lib/i18n';
import { transferAlightLegs } from '../../lib/journeyTransfers';

interface Endpoint {
  name: string;
  stopId?: string;
}

function cleanPlaceName(name: string | undefined | null): string | undefined {
  if (!name) return undefined;
  const trimmed = name.trim();
  if (!trimmed) return undefined;
  // Server / geocode placeholders — prefer a real stop name when available.
  if (/^(origin|start|your location|current location)$/i.test(trimmed)) return undefined;
  return trimmed;
}

function originOf(legs: Leg[]): Endpoint {
  const first = legs[0];
  if (!first) return { name: t('Starting point') };

  if (first.mode === 'transit') {
    return {
      name: cleanPlaceName(first.fromName) ?? t('Boarding stop'),
      stopId: first.from.stopId,
    };
  }

  const fromWalk = cleanPlaceName(first.fromName);
  if (fromWalk) return { name: fromWalk, stopId: first.from?.stopId };

  // Walk-to-first-stop: Moovit shows the boarding stop as the origin label.
  const board = legs.find((l): l is Extract<Leg, { mode: 'transit' }> => l.mode === 'transit');
  if (board) {
    return {
      name: cleanPlaceName(board.fromName) ?? t('Starting point'),
      stopId: board.from.stopId,
    };
  }

  return { name: t('Starting point'), stopId: first.from?.stopId };
}

function destinationOf(leg: Leg | undefined): string {
  if (!leg) return t('Destination');
  return leg.toName ? displayPlaceLabel(leg.toName) : t('Destination');
}

function WalkRow({ leg }: ItineraryWalkRowProps) {
  return (
    <>
      <div className="itin__title">{t('Walk {dist}', { dist: formatDistance(leg.distanceM) })}</div>
      <div className="itin__sub">
        {t('{n} min', { n: Math.max(1, Math.round(leg.durationSec / 60)) })}
        {leg.toName ? ` · ${t('to {name}', { name: displayPlaceLabel(leg.toName) })}` : ''}
      </div>
    </>
  );
}

function LineOptionRow({
  option,
  boardName,
  departNow,
  onPick,
}: {
  option: LineOption;
  boardName: string;
  departNow?: boolean;
  onPick?: (journey: Journey) => void;
}) {
  const { route, leg, journey, selected } = option;
  const times = option.departures.slice(0, 3);
  const headsign = transitDestinationLabel(route, leg?.headsign);
  const otherStop = leg && leg.fromName !== boardName ? leg.fromName : undefined;
  const pickable = !selected && journey && onPick;
  return (
    <li>
      <button
        type="button"
        className={`itin__option${selected ? ' is-selected' : ''}`}
        disabled={!pickable}
        aria-pressed={selected}
        onClick={() => pickable && onPick(journey)}
      >
        <span className="itin__option-main">
          <span className="itin__option-line">
            <BundledLineBadge routes={[route]} />
            {headsign ? <span className="itin__headsign">{headsign}</span> : null}
          </span>
          <span className="itin__option-sub">
            {selected ? t('Your line') : t('Tap to ride this line')}
            {otherStop ? ` · ${t('from {name}', { name: otherStop })}` : ''}
          </span>
        </span>
        <span className="itin__option-when">
          {leg ? <OptionEta leg={leg} departNow={departNow} /> : null}
          {times.length > 0 ? (
            <span className="itin__option-times">{times.map((s) => formatClock12h(s)).join(', ')}</span>
          ) : null}
        </span>
      </button>
    </li>
  );
}

function OptionEta({ leg, departNow }: { leg: TransitLeg; departNow?: boolean }) {
  const eta = useTransitLegEta(leg, undefined, departNow);
  return <TransitLegEtaBadge eta={eta} />;
}

function TransitRow({
  leg,
  hideBoardStop,
  onStopClick,
  alternatives,
  departNow,
  transferTo,
  lineOptions,
  onPickLine,
}: ItineraryTransitRowProps) {
  const middle = leg.intermediateStops.slice(1, -1);
  // Moovit: with a line choice the row shows the line being ridden + "Switch",
  // and every line of the bundle is listed separately with its own times.
  const choosing = Boolean(lineOptions && lineOptions.length > 1);
  const routes = choosing
    ? [leg.route]
    : alternatives && alternatives.length > 0
      ? alternatives
      : [leg.route];
  const eta = useTransitLegEta(leg, choosing ? undefined : alternatives, departNow);
  const destination = transitDestinationLabel(leg.route, leg.headsign);
  const next = choosing && onPickLine ? nextLineOption(lineOptions!) : undefined;

  return (
    <>
      <div className="itin__line-row">
        <SwipeRail className="itin__line">
          <BundledLineBadge routes={routes} />
          {destination ? <span className="itin__headsign">{destination}</span> : null}
        </SwipeRail>
        {next?.journey ? (
          <button
            type="button"
            className="itin__switch"
            onClick={() => onPickLine!(next.journey!)}
            aria-label={t('Switch to line {line}', { line: lineLabel(next.route) })}
          >
            {t('Change')}
          </button>
        ) : null}
        <TransitLegEtaBadge eta={eta} />
      </div>

      {choosing && (
        <ul className="itin__options" aria-label={t('Lines for this ride')}>
          {lineOptions!.map((o) => (
            <LineOptionRow
              key={corridorRouteKey(o.route)}
              option={o}
              boardName={leg.fromName}
              departNow={departNow}
              onPick={onPickLine}
            />
          ))}
        </ul>
      )}

      {!hideBoardStop && (
        <button
          type="button"
          className="itin__stop"
          onClick={() => leg.from.stopId && onStopClick(leg.from.stopId)}
        >
          <span>{leg.fromName}</span>
          <ArrivalEta
            className="itin__stop-eta"
            confidence={eta.confidence ?? (eta.live ? 'high' : 'none')}
            label={formatClock12h(eta.departure)}
            hideClock
          />
        </button>
      )}

      {middle.length > 0 && (
        <details className="itin__mids">
          <summary>
            {middle.length === 1 ? t('1 stop') : t('{n} stops', { n: middle.length })}
          </summary>
          <ol>
            {middle.map((s, i) => (
              <li key={i}>
                <button
                  type="button"
                  className="itin__stop itin__stop--sm"
                  onClick={() => onStopClick(s.id)}
                >
                  <span>{s.name}</span>
                  <span>{formatClock12h(s.arrival)}</span>
                </button>
              </li>
            ))}
          </ol>
        </details>
      )}

      <button
        type="button"
        className={`itin__stop${transferTo ? ' itin__stop--transfer' : ''}`}
        onClick={() => leg.to.stopId && onStopClick(leg.to.stopId)}
        aria-label={transferTo ? t('Transfer at {name}', { name: leg.toName }) : undefined}
      >
        <span>{leg.toName}</span>
        <span>{formatClock12h(leg.arrival)}</span>
      </button>
      <div className="itin__sub">
        {leg.route.agency} · {t('{time} ride', { time: formatDuration(leg.durationSec) })}
      </div>
    </>
  );
}

export function ItineraryTimeline({
  journey,
  transitAlternatives,
  lineOptions,
  onPickLine,
  departNow = false,
  onStopClick,
}: ItineraryTimelineProps) {
  const { legs } = journey;
  const first = legs[0];
  const last = legs[legs.length - 1];
  const origin = originOf(legs);
  const firstIsTransit = first?.mode === 'transit';

  const transfers = transferAlightLegs(legs);
  let transitIdx = 0;

  return (
    <ol className="itin" aria-label={t("Itinerary")}>
      <ItineraryRow node="origin" connector={firstIsTransit ? 'solid' : 'dotted'}>
        <div className="itin__head">
          <div>
            <div className="itin__place">{origin.name}</div>
            {origin.stopId && <div className="itin__id">{t("ID")} {origin.stopId}</div>}
          </div>
          <div className="itin__when">
            <div className="itin__clock">{formatClock12h(journey.departSeconds)}</div>
            <div className="itin__when-label">{t("Leave at")}</div>
          </div>
        </div>
      </ItineraryRow>

      {legs.map((leg, i) => {
        if (leg.mode === 'walk') {
          return (
            <ItineraryRow key={i} node="walk" connector="dotted">
              <WalkRow leg={leg} />
            </ItineraryRow>
          );
        }
        const alts = transitAlternatives?.[transitIdx];
        const slot = transitIdx;
        const options = lineOptions?.[slot];
        transitIdx += 1;
        return (
          <ItineraryRow key={i} node="transit" connector="solid">
            <TransitRow
              leg={leg}
              hideBoardStop={i === 0}
              onStopClick={onStopClick}
              alternatives={alts}
              lineOptions={options}
              onPickLine={onPickLine ? (j) => onPickLine(slot, j) : undefined}
              departNow={departNow}
              transferTo={(() => {
                const x = transfers.get(i);
                return x ? { route: x.toLeg.route, walkM: x.walkM } : undefined;
              })()}
            />
          </ItineraryRow>
        );
      })}

      <ItineraryRow node="destination" connector="none" place={placeKindOf(last?.toName)}>
        <div className="itin__head">
          <div className="itin__place">{destinationOf(last)}</div>
          <div className="itin__when">
            <div className="itin__clock">{formatClock12h(journey.arrivalSeconds)}</div>
            <div className="itin__when-label">{t("Arrive")}</div>
          </div>
        </div>
      </ItineraryRow>
    </ol>
  );
}