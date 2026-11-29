/**
 * Popup for a stop on a tapped live bus's route: when that bus (or, failing that,
 * the next one of the line) reaches the stop, in the shared arrival badge.
 */

import { useMemo } from 'react';
import type { VehicleRouteResponse } from '../../types';
import { useStopDepartures } from '../trip/useStopDepartures';
import {
  accuracyCaption,
  confidenceClass,
  formatEtaLabel,
  isLiveConfidence,
  resolveConfidence,
  resolveSource,
} from '../../lib/arrivalAccuracy';
import { formatClock12h, secondsSinceLocalMidnight } from '../../lib/format';
import { lineDisplayColor } from '../../lib/lineColor';
import { railTrainNumber } from '../../lib/railLabel';
import { ArrivalEta } from '../shared/ArrivalEta';
import { t } from '../../lib/i18n';
import { StopPopupCard, StopPopupEta } from './StopPopupCard';

export function VehicleStopPopup({
  route,
  stop,
  vehicleId,
  onClose,
  onOpenStop,
}: {
  route: VehicleRouteResponse;
  stop: VehicleRouteResponse['stops'][number];
  vehicleId: string;
  onClose: () => void;
  onOpenStop?: () => void;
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

  const bg = lineDisplayColor(route.line);
  const next = pick.next;
  const confidence = resolveConfidence(next);
  const live = isLiveConfidence(confidence);
  const source = resolveSource(next);

  let body;
  if (stop.passed) {
    body = <div className="stop-pop__note">{t('This bus already passed this stop')}</div>;
  } else if (next) {
    const mins = Math.max(0, next.minutes);
    const clock = live
      ? formatClock12h((secondsSinceLocalMidnight() + mins * 60) % 86400)
      : formatClock12h(next.departure);
    body = (
      <StopPopupEta
        badge={
          <ArrivalEta
            variant="pill"
            size="lg"
            confidence={confidence}
            source={source}
            label={formatEtaLabel(mins, { departureSec: next.departure })}
          />
        }
        clock={mins <= 60 ? clock : undefined}
        note={
          <>
            <span className={`arr-eta__caption ${confidenceClass(confidence)}`}>{accuracyCaption(confidence, source)}</span>
            {!pick.thisBus ? <span className="stop-pop__sub">{t('next bus of this line')}</span> : null}
          </>
        }
      />
    );
  } else {
    body = <div className="stop-pop__note stop-pop__loading">{t('Loading arrival time…')}</div>;
  }

  return (
    <StopPopupCard
      name={stop.name}
      code={stop.code}
      lineColor={bg}
      typeName={route.line.typeName}
      lineLabel={railTrainNumber(route.line, route.headsign)}
      headsign={route.headsign}
      tag={stop.passed ? 'passed' : null}
      onClose={onClose}
      onOpenStop={onOpenStop}
    >
      {body}
    </StopPopupCard>
  );
}
