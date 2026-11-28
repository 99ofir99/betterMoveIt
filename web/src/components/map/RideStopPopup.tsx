/**
 * Popup body for a tapped stop dot on the route map: the stop, the line, and when
 * the planned bus is expected there, in the shared arrival badge (live colours or
 * a clock for timetable times).
 */

import { useEffect, useState } from 'react';
import type { TransitLeg } from '../../types';
import { useTransitLegEta } from '../directions/useTransitLegEta';
import { stopArrivalEta, type RideStop } from '../../lib/stopArrivalEta';
import { formatEtaLabel, isLiveConfidence } from '../../lib/arrivalAccuracy';
import { contrastText, formatClock12h, routeColor } from '../../lib/format';
import { railTrainNumber } from '../../lib/railLabel';
import { ArrivalEta } from '../shared/ArrivalEta';
import { t } from '../../lib/i18n';

export function RideStopPopup({ leg, stop }: { leg: TransitLeg; stop: RideStop }) {
  const boarding = useTransitLegEta(leg);
  // Re-read the clock every 20 s so "4 min" counts down between board polls.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), 20_000);
    return () => window.clearInterval(id);
  }, []);
  const eta = stopArrivalEta(leg, stop.arrival, boarding);
  const clock = formatClock12h(eta.clockSec % 86400);
  const label = eta.passed
    ? t('Passed at {time}', { time: clock })
    : formatEtaLabel(eta.minutes, { departureSec: eta.clockSec % 86400, nextDay: eta.nextDay });
  const live = isLiveConfidence(eta.confidence);
  const bg = routeColor(leg.route.color, leg.route.typeName);
  const lineLabel = railTrainNumber(leg.route, leg.headsign);
  const dir = typeof document !== 'undefined' ? document.documentElement.dir || 'ltr' : 'ltr';

  return (
    <div className="ride-stop-pop" dir={dir}>
      <div className="ride-stop-pop__name" dir="auto">
        {stop.name}
      </div>
      <div className="ride-stop-pop__line">
        <span className="ride-stop-pop__chip" style={{ background: bg, color: contrastText(bg) }}>
          {lineLabel}
        </span>
        {leg.headsign ? <span dir="auto">{t('To {place}', { place: leg.headsign })}</span> : null}
      </div>
      <ArrivalEta
        variant="pill"
        size="lg"
        confidence={eta.passed ? 'none' : eta.confidence}
        source={eta.source}
        label={label}
        caption={!eta.passed && live}
        hideClock={eta.passed}
      />
      {!eta.passed && (eta.minutes <= 60 || live) ? (
        <div className="ride-stop-pop__clock">
          {live ? t('Expected at {time}', { time: clock }) : t('Scheduled at {time}', { time: clock })}
        </div>
      ) : null}
    </div>
  );
}
