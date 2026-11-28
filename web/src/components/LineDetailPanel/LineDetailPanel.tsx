/**
 * Line detail — Moovit sheet: compact header, direction swap, stop rail,
 * expanded schedule card, Start → onboard ride.
 */

import { useEffect, useRef, useState } from 'react';
import { isLiveTrackableRoute } from '../../lib/prioritizeVehicles';
import { isHeavyRailRoute, railTrainNumber } from '../../lib/railLabel';
import { RouteBadge } from '../common/RouteBadge';
import { Icon } from '../icons/Icon';
import { LineDestinationBar } from './LineDestinationBar';
import { LineDetailActions } from './LineDetailActions';
import { LineDirectionHeader } from './LineDirectionHeader';
import { LineStopList } from './LineStopList';
import { LineTimetable } from './LineTimetable';
import type { LineDetailPanelProps } from './types';
import { useLineDetail } from './useLineDetail';
import { t } from '../../lib/i18n';
import { RippleLoader } from '../common/RippleLoader';
import { operatorColor } from '../../lib/operatorColor';

function agencyLabel(agency: string | undefined): string {
  if (!agency) return '';
  // GTFS sometimes stores a bare agency_id like "34".
  if (/^\d+$/.test(agency.trim())) return '';
  return agency;
}

export function LineDetailPanel({
  lineId,
  onClose,
  onOpenStop: _onOpenStop,
  onGeometryChange,
  onStartLineRide,
  onSwitchLine,
  onLineLoaded,
  onLiveLocation,
  initialDirection,
  anchorStop,
  timetableStop,
  onOpenTimetable,
  onCloseTimetable,
}: LineDetailPanelProps) {
  const s = useLineDetail(lineId, onGeometryChange, onSwitchLine, initialDirection, anchorStop);
  const rootRef = useRef<HTMLDivElement>(null);
  // Opened from a stop: bring that stop's card into view (it may be far down the list).
  const showTimetable = Boolean(timetableStop && s.line);
  /** Bumped when leaving the timetable: the stop list remounts at the top. */
  const [backFromTimetable, setBackFromTimetable] = useState(0);
  const wasTimetable = useRef(false);
  useEffect(() => {
    if (wasTimetable.current && !showTimetable) setBackFromTimetable((n) => n + 1);
    wasTimetable.current = showTimetable;
  }, [showTimetable]);
  useEffect(() => {
    if (!s.anchorFocusTick && !backFromTimetable) return;
    const id = requestAnimationFrame(() => {
      // Scroll only the stop list: scrollIntoView would also shift the sheet and map.
      const list = rootRef.current?.querySelector<HTMLElement>('.lnd-stops');
      const row = list?.querySelector<HTMLElement>('.lnd-stop.is-focused');
      if (!list || !row) return;
      const top = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
      list.scrollTop += top - Math.max(0, (list.clientHeight - row.offsetHeight) / 3);
    });
    return () => cancelAnimationFrame(id);
  }, [s.anchorFocusTick, backFromTimetable]);
  const onLineLoadedRef = useRef(onLineLoaded);
  onLineLoadedRef.current = onLineLoaded;
  useEffect(() => {
    if (s.line) onLineLoadedRef.current?.(s.line);
  }, [s.line]);
  // No live location for light rail / trains (R1 would otherwise match bus 1).
  const liveHandler = s.line && isLiveTrackableRoute(s.line) ? onLiveLocation : undefined;
  const boardStop =
    s.boardIndex != null && s.data ? s.data.stops[s.boardIndex] : null;
  const agency = agencyLabel(s.line?.agency);
  const badgeLabel = s.line
    ? isHeavyRailRoute(s.line)
      ? railTrainNumber(s.line)
      : s.line.displayName || s.line.shortName
    : '';

  const handleSelectStop = (index: number) => {
    if (s.pickingDestination) {
      const journey = s.selectStopForRide(index);
      if (journey && onStartLineRide) onStartLineRide(journey);
      return;
    }
    s.focusStop(index);
  };

  return (
    <div className="line-detail" ref={rootRef}>
      <div className="lnd-header">
        <button
          type="button"
          className="lnd-header__back"
          onClick={showTimetable && onCloseTimetable ? onCloseTimetable : onClose}
          aria-label={t("Back")}
        >
          <Icon name="arrow-back" size={22} />
        </button>
        {s.line && (
          <RouteBadge
            className="lnd-header__badge"
            label={badgeLabel}
            typeName={s.line.typeName}
            color={s.line.color}
            accentColor={operatorColor(s.line)}
          />
        )}
        <div className="lnd-header__titles">
          <div className="lnd-header__agency" dir="auto">
            {agency}
          </div>
        </div>
      </div>

      {showTimetable && s.line && timetableStop && (
        <LineTimetable
          line={s.line}
          badgeLabel={badgeLabel}
          stop={timetableStop}
          direction={s.direction}
          todayDow={s.data?.time?.dow}
          onLiveLocation={liveHandler}
        />
      )}

      {!showTimetable && s.pickingDestination && boardStop && (
        <LineDestinationBar boardName={boardStop.name} onCancel={s.cancelPick} />
      )}

      {!showTimetable && !s.pickingDestination && (
        <LineDirectionHeader
          label={s.directionLabel}
          canChange={s.canChangeDirection}
          onChangeDirection={s.changeDirection}
        />
      )}

      {s.error && !s.data && <p className="error-text">{s.error}</p>}
      {!s.data && !s.error && <RippleLoader compact label={t("Loading line…")} />}

      {!showTimetable && s.data && (
        <LineStopList
          stops={s.data.stops}
          focusedIndex={s.focusedIndex}
          boardIndex={s.boardIndex}
          pickingDestination={s.pickingDestination}
          onSelectStop={handleSelectStop}
          onLiveLocation={liveHandler}
          onTimetable={onOpenTimetable}
          lineIndex={Number.isFinite(Number(lineId)) ? Number(lineId) : undefined}
          direction={s.data.direction}
        />
      )}

      {!showTimetable && onStartLineRide && s.data && s.data.stops.length > 1 && (
        <LineDetailActions
          canStart
          pickingDestination={s.pickingDestination}
          favored={s.favored}
          onStart={s.beginStartFromSelection}
          onToggleFavourite={s.toggleFavourite}
        />
      )}

      <span hidden>{s.favTick}</span>
    </div>
  );
}
