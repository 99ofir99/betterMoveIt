/** Presentational journey list and detail. */

import { useEffect, useState } from 'react';
import type { Journey, RouteInfo, TransitLeg } from '../types';
import {
  formatClock,
  formatClock12h,
  formatDistance,
  formatDuration,
  formatDurationMins,
  formatLeaveMinutes,
} from '../lib/format';
import { lineDisplayColor } from '../lib/lineColor';
import { busesAfterPlanned, legBoardingEta, type LeaveEtaEntry } from '../lib/boardingEta';
import { useClockTick } from '../lib/useClockTick';
import { isHeavyRailRoute, transitDestinationLabel } from '../lib/railLabel';
import { api } from '../lib/api';
import { previewLegs } from '../lib/previewLegs';
import { journeyDayLabel } from '../lib/journeyStale';
import { useLiveJourney } from '../lib/liveJourney';
import { BundledLineBadge } from './common/BundledLineBadge';
import { SwipeRail } from './common/SwipeRail';
import { ChevronRightIcon, WalkIcon } from './icons';
import { ArrivalStatusIcon } from './shared/ArrivalEta';
import { confidenceClass } from '../lib/arrivalAccuracy';
import { TripStartBar } from './trip/TripStartBar';
import { TripTips } from './results/TripTips';
import type { JourneyDetailProps, JourneyListProps } from './types';
import type { TripInsightLabel } from '../lib/types';
import { t, tn, seqArrow } from '../lib/i18n';

export function JourneyList({ journeys, selected, flash, onSelect, departNow, insights }: JourneyListProps) {
  return (
    <ul className="journey-list" role="listbox" aria-label={t("Journey options")}>
      {journeys.map((card, i) => (
        <li key={`${card.journey.departSeconds}-${i}`}>
          <JourneyCard
            card={card}
            index={i}
            selected={i === selected}
            flash={i === flash}
            onSelect={onSelect}
            departNow={departNow}
            tips={insights?.get(i) ?? []}
          />
        </li>
      ))}
    </ul>
  );
}

function JourneyCard({
  card,
  index,
  selected,
  flash,
  onSelect,
  departNow,
  tips,
}: {
  card: JourneyListProps['journeys'][number];
  index: number;
  selected: boolean;
  flash: boolean;
  onSelect: (i: number) => void;
  departNow?: boolean;
  tips: readonly TripInsightLabel[];
}) {
  // Times as the trip is expected to run now (tracked buses carry their delay), so the
  // card agrees with "Leaves in" below it and with the route details.
  const j = useLiveJourney(card.journey);
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      data-journey-index={index}
      className={`journey-card ${selected ? 'is-selected' : ''} ${flash ? 'is-flash' : ''}`}
      onClick={() => onSelect(index)}
    >
      <div className="journey-card__layout">
        <div className="journey-card__left">
          <div className="journey-card__duration-big">{formatDurationMins(j.durationSec)}</div>
          {journeyDayLabel(j) ? (
            <div className="journey-card__day">{journeyDayLabel(j)}</div>
          ) : null}
          <div className="journey-card__times">
            <span className="journey-card__clock">{formatClock12h(j.departSeconds)}</span>
            <span className="journey-card__times-rail" aria-hidden="true" />
            <span className="journey-card__clock journey-card__clock--arrive">{formatClock12h(j.arrivalSeconds)}</span>
          </div>
        </div>

        <div className="journey-card__main">
          <ClampedRouteSequence journey={j} transitAlternatives={card.transitAlternatives} />
          <JourneyCardFooter
            journey={j}
            departNow={departNow}
            firstTransitAlts={card.transitAlternatives[0]}
          />
          <TripTips labels={tips} />
        </div>
      </div>
    </button>
  );
}

/** Walk + transit chips; clamps alternative lines onto the same leg slot (Moovit). */
function ClampedRouteSequence({
  journey,
  transitAlternatives,
}: {
  journey: Journey;
  transitAlternatives: RouteInfo[][];
}) {
  let transitIdx = 0;
  return (
    <SwipeRail className="journey-card__legs" legSequence aria-label={t("Route legs")}>
      {previewLegs(journey.legs).map((leg, li) => {
        const sep =
          li > 0 ? (
            <span className="journey-card__leg-sep" aria-hidden="true">
              <ChevronRightIcon size={12} className="journey-card__leg-sep-icon" />
            </span>
          ) : null;

        if (leg.mode === 'walk') {
          return (
            <span key={li} className="journey-card__leg-wrap">
              {sep}
              <WalkChip distanceM={leg.distanceM} />
            </span>
          );
        }

        const alts = transitAlternatives[transitIdx] ?? [leg.route];
        transitIdx += 1;
        const railDest =
          isHeavyRailRoute(leg.route) ? transitDestinationLabel(leg.route, leg.headsign) : '';
        return (
          <span key={li} className="journey-card__leg-wrap">
            {sep}
            <BundledLineBadge routes={alts} />
            {railDest ? (
              <span className="journey-card__rail-dest" dir="auto">
                {railDest}
              </span>
            ) : null}
          </span>
        );
      })}
    </SwipeRail>
  );
}

function WalkChip({ distanceM }: { distanceM: number }) {
  return (
    <span
      className="leg-chip leg-chip--moovit-walk"
      title={t('Walk {dist}', { dist: formatDistance(distanceM) })}
      role="img"
      aria-label={t('Walk {dist}', { dist: formatDistance(distanceM) })}
    >
      <WalkIcon size={20} />
    </span>
  );
}

/** Results card: buses further than this show their clock time instead of minutes. */
const CARD_MINUTES_MAX = 30;

function JourneyCardFooter({
  journey,
  departNow,
  firstTransitAlts,
}: {
  journey: Journey;
  departNow?: boolean;
  /** All clamped alternatives for the first transit leg — used to widen live leave-time lookup. */
  firstTransitAlts?: RouteInfo[];
}) {
  const firstTransit = journey.legs.find((l): l is TransitLeg => l.mode === 'transit');
  /** Buses of the same line(s) after the planned one, from the boarding stop's board. */
  const [later, setLater] = useState<LeaveEtaEntry[]>([]);
  // The planned bus counts down from the clock between board refreshes.
  useClockTick();

  // Stable key: sorted alt names so the effect only re-runs when alternatives actually change.
  const altNamesKey = firstTransitAlts?.map((r) => r.shortName || r.displayName).sort().join(',');
  const plannedTrip = firstTransit?.tripIndex;

  useEffect(() => {
    // Following buses only when planning "Depart now" (the board is always from now).
    if (!departNow || !firstTransit?.from.stopId) {
      setLater([]);
      return;
    }
    const stopId = firstTransit.from.stopId;
    const altRoutes = firstTransitAlts ?? [firstTransit.route];

    const ctrl = new AbortController();
    const poll = () => {
      void api
        .stopDepartures(stopId, ctrl.signal)
        .then((board) => {
          if (ctrl.signal.aborted) return;
          setLater(busesAfterPlanned(board.departures, altRoutes, plannedTrip, 2));
        })
        .catch(() => {
          if (!ctrl.signal.aborted) setLater([]);
        });
    };
    poll();
    // Refresh board every 20s so ETAs track the bus (Moovit cadence).
    const id = window.setInterval(poll, 20_000);
    return () => {
      ctrl.abort();
      window.clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [departNow, firstTransit?.from.stopId, altNamesKey, plannedTrip]);

  if (!firstTransit) return null;

  const stop = firstTransit.fromName || t('the stop');

  // Leave-at / arrive-by: the planned bus's own clock at the stop.
  if (!departNow) {
    return (
      <p className="journey-card__footer">
        {t('Departs {time} from {stop}', { time: formatClock12h(firstTransit.departure), stop })}
      </p>
    );
  }

  // The planned bus first: the same time the card and the route details show for it
  // (timetable + live delay). Then the buses after it.
  const planned = legBoardingEta(firstTransit);
  const following = later.filter((e) => planned.departed || e.minutes >= planned.minutes);
  const entries = planned.departed ? following : [planned, ...following].slice(0, 3);
  if (entries.length === 0) {
    return (
      <p className="journey-card__footer">
        {t('Departed')} · {t('from {stop}', { stop })}
      </p>
    );
  }
  const nextDay = Boolean(entries[0]?.nextDay);

  // Moovit: each time carries its own state. A tracked bus is coloured with the live
  // icon beside it; a timetable time next to it stays plain.
  return (
    <p className="journey-card__footer">
      {t("Leaves")}{' '}
      {entries.map((e, i) => {
        // Moovit card: near buses in minutes, a later one as its clock ("5, 18, 10:46").
        const label =
          !e.nextDay && e.minutes > CARD_MINUTES_MAX && Number.isFinite(e.departure)
            ? formatClock(e.departure)
            : formatLeaveMinutes(e.minutes, {
                nextDay: e.nextDay,
                departureSec: e.departure,
                live: e.live,
              });
        const confidence = e.confidence ?? (e.live ? 'high' : 'none');
        const marked = e.live || confidence === 'off_route';
        return (
          <span key={`${i}-${e.departure}`}>
            {i > 0 ? ', ' : ''}
            <strong
              className={
                marked
                  ? `journey-card__footer-live ${confidenceClass(confidence)}${e.live ? ' is-live' : ''}`
                  : 'journey-card__footer-live'
              }
            >
              {marked ? (
                <span className="journey-card__live-icon">
                  <ArrivalStatusIcon confidence={confidence} size={12} />
                </span>
              ) : null}
              {label}
            </strong>
          </span>
        );
      })}
      {nextDay ? t(' (next day)') : ''} {t('from {stop}', { stop })}
    </p>
  );
}

/**
 * @deprecated Not rendered anywhere in the current app.
 * The active Moovit-style detail panel is `DirectionsSheet` (via DraggableSheet in App.tsx).
 * Kept here for reference; remove once confirmed safe.
 */
export function JourneyDetail({
  journey,
  transitAlternatives,
  onClose,
  onStopClick,
  onStartTrip,
}: JourneyDetailProps) {
  let transitIdx = 0;

  return (
    <div className="journey-detail">
      <div className="journey-detail__header">
        <div>
          <div className="journey-detail__time">
            {formatClock(journey.departSeconds)} {seqArrow()} {formatClock(journey.arrivalSeconds)}
          </div>
          <div className="journey-detail__summary">
            {formatDuration(journey.durationSec)} ·{' '}
            {journey.transfers === 0
              ? t('direct')
              : tn(journey.transfers, '1 change', '{n} changes')}
          </div>
        </div>
        <button className="icon-button" onClick={onClose} aria-label={t("Back to journey list")} type="button">
          ×
        </button>
      </div>

      <ol className="leg-list">
        {journey.legs.map((leg, i) => {
          if (leg.mode === 'walk') {
            return (
              <li key={i} className="leg leg--walk">
                <div className="leg__row">
                  <span className="leg__rail leg__rail--walk" aria-hidden="true" />
                  <div>
                    <div className="leg__title">{t('Walk {dist}', { dist: formatDistance(leg.distanceM) })}</div>
                    <div className="leg__sub">
                      {leg.fromName ?? t('Start')} {seqArrow()} {leg.toName}
                      <span className="leg__aside"> · {t('{n} min', { n: Math.round(leg.durationSec / 60) })}</span>
                    </div>
                  </div>
                </div>
              </li>
            );
          }

          const alts = transitAlternatives?.[transitIdx] ?? [leg.route];
          transitIdx += 1;
          const railDest = transitDestinationLabel(leg.route, leg.headsign);

          return (
            <li key={i} className="leg leg--transit">
              <div className="leg__row">
                <span
                  className="leg__rail"
                  aria-hidden="true"
                  style={{ background: lineDisplayColor(leg.route) }}
                />
                <div className="leg__body">
                  <div className="leg__line">
                    <BundledLineBadge routes={alts} />
                    {railDest ? <span className="leg__headsign">{seqArrow()} {railDest}</span> : null}
                  </div>

                  <div className="leg__stops">
                    <button
                      type="button"
                      className="leg__stop"
                      onClick={() => leg.from.stopId && onStopClick(leg.from.stopId)}
                    >
                      <span className="leg__dot" />
                      <span className="leg__stop-name">{leg.fromName}</span>
                      <span className="leg__time">{formatClock(leg.departure)}</span>
                    </button>

                    <details className="leg__intermediate">
                      <summary>
                        {tn(Math.max(0, leg.intermediateStops.length - 2), '1 stop', '{n} stops')}
                      </summary>
                      <ol>
                        {leg.intermediateStops.slice(1, -1).map((s, si) => (
                          <li key={si}>
                            <button
                              type="button"
                              className="leg__stop leg__stop--small"
                              onClick={() => onStopClick(s.id)}
                            >
                              <span className="leg__dot leg__dot--small" />
                              <span className="leg__stop-name">{s.name}</span>
                              <span className="leg__time">{formatClock(s.arrival)}</span>
                            </button>
                          </li>
                        ))}
                      </ol>
                    </details>

                    <button
                      type="button"
                      className="leg__stop"
                      onClick={() => leg.to.stopId && onStopClick(leg.to.stopId)}
                    >
                      <span className="leg__dot leg__dot--end" />
                      <span className="leg__stop-name">{leg.toName}</span>
                      <span className="leg__time">{formatClock(leg.arrival)}</span>
                    </button>
                  </div>

                  <div className="leg__footnote">
                    {leg.route.agency} · {t('{n} min ride', { n: Math.round(leg.durationSec / 60) })}
                  </div>
                </div>
              </div>
            </li>
          );
        })}
      </ol>

      {onStartTrip && (
        <div className="journey-detail__start-wrap">
          <TripStartBar onStart={onStartTrip} />
        </div>
      )}
    </div>
  );
}
