/**
 * Moovit stop row: compact name on the rail, or an elevated schedule card
 * when focused.
 */

import { LineStopEta } from './LineStopEta';
import type { LineStopRowProps } from './types';
import { t } from '../../lib/i18n';
import { BusIcon, TimetableIcon } from '../shared/icons';

export function LineStopRow({
  stop,
  focused,
  isBoard,
  isLast,
  pickingDestination,
  disabled,
  onSelect,
  index,
  onLiveLocation,
  onTimetable,
  lineIndex,
  direction,
}: LineStopRowProps) {
  return (
    <li
      className={[
        'lnd-stop',
        focused ? 'is-focused' : '',
        isBoard ? 'is-board' : '',
        isLast ? 'is-last' : '',
        disabled ? 'is-disabled' : '',
        pickingDestination && !disabled && !isBoard ? 'is-dest-candidate' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <button
        type="button"
        className="lnd-stop__hit"
        disabled={disabled}
        onClick={() => onSelect(index)}
        aria-label={
          isBoard
            ? t('{name}, boarding stop', { name: stop.name })
            : pickingDestination
              ? t('Get off at {name}', { name: stop.name })
              : t('Select {name}', { name: stop.name })
        }
      >
        <span className="lnd-stop__rail" aria-hidden>
          <span className="lnd-stop__dot" />
        </span>

        {focused ? (
          <span className="lnd-stop__card">
            <span className="lnd-stop__card-top">
              <span className="lnd-stop__card-main">
                <span className="lnd-stop__name" dir="auto">
                  {stop.name}
                </span>
                <span className="lnd-stop__meta">
                  {stop.code ? <span>{t("ID")} {stop.code}</span> : null}
                  {isBoard ? <span className="lnd-stop__pill">{t("Starting here")}</span> : null}
                </span>
              </span>
              <LineStopEta stop={stop} lineIndex={lineIndex} direction={direction} />
            </span>
            {(onLiveLocation || onTimetable) && (
              <span className="lnd-stop__card-actions">
                {/* span, not button: the whole row is already a button */}
                {onLiveLocation && (
                <span
                  className="lnd-stop__live"
                  role="button"
                  tabIndex={0}
                  onClick={(e) => {
                    e.stopPropagation();
                    onLiveLocation(stop);
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' && e.key !== ' ') return;
                    e.preventDefault();
                    e.stopPropagation();
                    onLiveLocation(stop);
                  }}
                >
                  <BusIcon size={14} />
                  {t("Live location")}
                </span>
                )}
                {onTimetable && (
                  <span
                    className="lnd-stop__tt"
                    role="button"
                    tabIndex={0}
                    aria-label={t('Timetable')}
                    title={t('Timetable')}
                    onClick={(e) => {
                      e.stopPropagation();
                      onTimetable(stop);
                    }}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' && e.key !== ' ') return;
                      e.preventDefault();
                      e.stopPropagation();
                      onTimetable(stop);
                    }}
                  >
                    <TimetableIcon size={24} />
                  </span>
                )}
              </span>
            )}
          </span>
        ) : (
          <span className="lnd-stop__plain">
            <span className="lnd-stop__name" dir="auto">
              {stop.name}
            </span>
            {isBoard && <span className="lnd-stop__pill">{t("Starting here")}</span>}
          </span>
        )}
      </button>
    </li>
  );
}
