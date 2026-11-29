/**
 * Popup body for a tapped stop dot on the route map: the stop, the line, and when
 * the planned bus is expected there, in the shared arrival badge (live colours or
 * a clock for timetable times).
 */

import { useEffect, useState } from 'react';
import type { TransitLeg } from '../../types';
import { useTransitLegEta } from '../directions/useTransitLegEta';
import { rideStops, stopArrivalEta, type RideStop } from '../../lib/stopArrivalEta';
import { useLiveLeg } from '../../lib/liveJourney';
import { accuracyCaption, confidenceClass, formatEtaLabel } from '../../lib/arrivalAccuracy';
import { formatClock12h } from '../../lib/format';
import { lineDisplayColor } from '../../lib/lineColor';
import { railTrainNumber } from '../../lib/railLabel';
import { ArrivalEta } from '../shared/ArrivalEta';
import { t } from '../../lib/i18n';
import { StopPopupCard, StopPopupEta, type StopPopupTag } from './StopPopupCard';

export function RideStopPopup({
  leg,
  stop,
  onClose,
  onOpenStop,
}: {
  leg: TransitLeg;
  stop: RideStop;
  onClose: () => void;
  onOpenStop?: () => void;
}) {
  // The ride as it runs now: every stop time already carries the bus's live delay.
  const liveLeg = useLiveLeg(leg);
  const boarding = useTransitLegEta(liveLeg);
  // Re-read the clock every 20 s so "4 min" counts down between board polls.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), 20_000);
    return () => window.clearInterval(id);
  }, []);
  const liveStop =
    rideStops(liveLeg).find((x) => x.id === stop.id && x.kind === stop.kind) ?? stop;
  const eta = stopArrivalEta(liveLeg, liveStop.arrival, boarding);
  const clock = formatClock12h(eta.clockSec % 86400);
  const bg = lineDisplayColor(leg.route);
  const tag: StopPopupTag = eta.passed
    ? 'passed'
    : stop.kind === 'board'
      ? 'board'
      : stop.kind === 'alight'
        ? 'alight'
        : null;
  const confidence = eta.passed ? 'none' : eta.confidence;

  return (
    <StopPopupCard
      name={stop.name}
      code={stop.code}
      lineColor={bg}
      typeName={leg.route.typeName}
      lineLabel={railTrainNumber(leg.route, leg.headsign)}
      headsign={leg.headsign}
      tag={tag}
      onClose={onClose}
      onOpenStop={onOpenStop}
    >
      {eta.passed ? (
        <div className="stop-pop__note">{t('Passed at {time}', { time: clock })}</div>
      ) : (
        <StopPopupEta
          badge={
            <ArrivalEta
              variant="pill"
              size="lg"
              confidence={confidence}
              source={eta.source}
              label={formatEtaLabel(eta.minutes, { departureSec: eta.clockSec % 86400, nextDay: eta.nextDay })}
            />
          }
          clock={eta.minutes <= 60 ? clock : undefined}
          note={<span className={`arr-eta__caption ${confidenceClass(confidence)}`}>{accuracyCaption(confidence, eta.source)}</span>}
        />
      )}
    </StopPopupCard>
  );
}
