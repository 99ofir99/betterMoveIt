/**
 * Popup for a stop on a tapped live bus's route: when that bus (or, failing that,
 * the next one of the line) reaches the stop, in the shared arrival badge.
 */

import { useMemo } from 'react';
import type { VehicleRouteResponse } from '../../types';
import { useStopDepartures } from '../trip/useStopDepartures';
import {
  formatEtaLabel,
  isLiveConfidence,
  resolveConfidence,
  resolveSource,
} from '../../lib/arrivalAccuracy';
import { contrastText, formatClock12h, routeColor, secondsSinceLocalMidnight } from '../../lib/format';
import { railTrainNumber } from '../../lib/railLabel';
import { ArrivalEta } from '../shared/ArrivalEta';
import { t } from '../../lib/i18n';

export function VehicleStopPopup({
  route,
  stop,
  vehicleId,
}: {
  route: VehicleRouteResponse;
  stop: VehicleRouteResponse['stops'][number];
  vehicleId: string;
}) {
  const board = useStopDepartures(stop.passed ? null : stop.id);
  const pick = useMemo(() => {
    const lineIdx = Number(route.lineId);
    const groups = board.filter(
      (g) => g.route.index === lineIdx || (g.route.shortName === route.line.shortName && g.headsign === route.headsign),
    );
    const all = groups.flatMap((g) => g.next).sort((a, b) => a.minutes - b.minutes);
    const mine = all.find((n) => n.vehicleId === vehicleId);
    return { next: mine ?? all[0] ?? null, thisBus: Boolean(mine) };
  }, [board, route.lineId, route.line.shortName, route.headsign, vehicleId]);

  const bg = routeColor(route.line.color, route.line.typeName);
  const dir = typeof document !== 'undefined' ? document.documentElement.dir || 'ltr' : 'ltr';
  const next = pick.next;
  const confidence = resolveConfidence(next);
  const live = isLiveConfidence(confidence);

  return (
    <div className="ride-stop-pop" dir={dir}>
      <div className="ride-stop-pop__name" dir="auto">
        {stop.name}
      </div>
      <div className="ride-stop-pop__line">
        <span className="ride-stop-pop__chip" style={{ background: bg, color: contrastText(bg) }}>
          {railTrainNumber(route.line, route.headsign)}
        </span>
        {route.headsign ? <span dir="auto">{t('To {place}', { place: route.headsign })}</span> : null}
      </div>
      {stop.passed ? (
        <div className="ride-stop-pop__clock">{t('This bus already passed this stop')}</div>
      ) : next ? (
        <>
          <ArrivalEta
            variant="pill"
            size="lg"
            confidence={confidence}
            source={resolveSource(next)}
            label={formatEtaLabel(Math.max(0, next.minutes), { departureSec: next.departure })}
            caption={live}
          />
          <div className="ride-stop-pop__clock">
            {live
              ? t('Expected at {time}', { time: formatClock12h((secondsSinceLocalMidnight() + Math.max(0, next.minutes) * 60) % 86400) })
              : t('Scheduled at {time}', { time: formatClock12h(next.departure) })}
            {!pick.thisBus && live ? ` · ${t('next bus of this line')}` : ''}
          </div>
        </>
      ) : (
        <div className="ride-stop-pop__clock">{t('Loading arrival time…')}</div>
      )}
    </div>
  );
}
