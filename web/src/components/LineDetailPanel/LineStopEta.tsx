/**
 * Arrival time on a line's focused stop card. Same source and badge as the stop
 * board: live minutes from the stop's departures (GPS colours), else the
 * timetable clock.
 */

import { useMemo } from 'react';
import type { DepartureNext, LineScheduleStop } from '../../types';
import { useStopDepartures } from '../trip/useStopDepartures';
import {
  formatEtaLabel,
  isLiveConfidence,
  resolveConfidence,
  resolveSource,
} from '../../lib/arrivalAccuracy';
import { departsTomorrow, formatClock12h } from '../../lib/format';
import { ArrivalEta } from '../shared/ArrivalEta';
import { t } from '../../lib/i18n';

/** This line's departures from a stop board (live ones carry GPS confidence). */
export function lineDeparturesAtStop(
  board: { route: { index?: number }; direction: number; next: DepartureNext[] }[],
  lineIndex: number,
  direction?: number,
): DepartureNext[] {
  const mine = board.filter((g) => g.route.index === lineIndex);
  const sameDir = direction == null ? mine : mine.filter((g) => g.direction === direction);
  return (sameDir.length ? sameDir : mine)
    .flatMap((g) => g.next)
    .sort((a, b) => a.minutes - b.minutes);
}

export function LineStopEta({
  stop,
  lineIndex,
  direction,
}: {
  stop: LineScheduleStop;
  lineIndex?: number;
  direction?: number;
}) {
  const board = useStopDepartures(lineIndex != null ? stop.id : null);
  const live = useMemo(
    () => (lineIndex != null ? lineDeparturesAtStop(board, lineIndex, direction) : []),
    [board, lineIndex, direction],
  );

  // The board knows live buses; the line schedule only the timetable.
  const first = live[0];
  if (first) {
    const confidence = resolveConfidence(first);
    const rest = live.slice(1, 3);
    return (
      <span className="lnd-stop__clock">
        <ArrivalEta
          className="lnd-stop__eta"
          variant="pill"
          size="lg"
          confidence={confidence}
          source={resolveSource(first)}
          label={formatEtaLabel(Math.max(0, first.minutes), { departureSec: first.departure })}
        />
        <span className="lnd-stop__clock-more">
          {[
            isLiveConfidence(confidence) ? null : formatClock12h(first.departure),
            ...rest.map((n) => formatClock12h(n.departure)),
          ]
            .filter(Boolean)
            .join(', ')}
        </span>
      </span>
    );
  }

  const times = stop.next.slice(0, 3);
  const primary = times[0];
  if (!primary) return null;
  return (
    <span className="lnd-stop__clock">
      <ArrivalEta
        className="lnd-stop__eta"
        variant="pill"
        size="lg"
        confidence="none"
        source="schedule"
        label={
          departsTomorrow(primary.minutes)
            ? t('Tomorrow {time}', { time: formatClock12h(primary.departure) })
            : formatClock12h(primary.departure)
        }
      />
      {times.length > 1 && (
        <span className="lnd-stop__clock-more">
          {times.slice(1).map((n) => formatClock12h(n.departure)).join(', ')}
        </span>
      )}
    </span>
  );
}
