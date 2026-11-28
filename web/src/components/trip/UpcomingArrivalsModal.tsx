/**
 * Moovit "Details & Timetables" sheet — upcoming arrivals at the boarding stop,
 * sorted by soonest pickup. Owned by TripProgressSheet as a shell overlay so it
 * steals focus from Live Directions (drag / dismiss stay on this sheet).
 */

import { useEffect, useRef } from 'react';
import { useAnimatedClose } from '../../lib/useAnimatedClose';
import { useDragToDismiss } from '../../lib/useDragToDismiss';
import { sameCorridorRoute } from '../../lib/corridorLine';
import { Icon } from '../icons/Icon';
import { DepartureOptionRow } from './DepartureOptionRow';
import { LegEndpoints } from './LegEndpoints';
import type { UpcomingArrivalsModalProps } from './types';
import { t } from '../../lib/i18n';
import type { RouteInfo } from '../../types';

export function UpcomingArrivalsModal({
  open,
  onClose,
  options,
  stopName,
  fromName,
  toName,
  onSwitch,
  selectedRoute,
  onSelectRoute,
}: UpcomingArrivalsModalProps) {
  // After the exit animation, run either a route pick or a plain close.
  const afterCloseRef = useRef<() => void>(() => onClose());
  const { closing, requestClose, closeClassName } = useAnimatedClose(() => {
    afterCloseRef.current();
  });
  const drag = useDragToDismiss(onClose);

  useEffect(() => {
    if (!open || closing || drag.dismissing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        afterCloseRef.current = () => onClose();
        requestClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, closing, drag.dismissing, requestClose]);

  if (!open) return null;

  const subtitle = stopName || fromName;
  const busy = closing || drag.dismissing;

  const beginClose = () => {
    if (busy) return;
    afterCloseRef.current = () => onClose();
    requestClose();
  };

  const beginSelect = (route: RouteInfo) => {
    if (busy || !onSelectRoute) return;
    afterCloseRef.current = () => onSelectRoute(route);
    requestClose();
  };

  return (
    <div
      className={`ld-arrivals-backdrop ${closeClassName}${
        drag.dismissing ? ' is-closing is-drag-dismiss' : ''
      }`.trim()}
      role="presentation"
      onClick={beginClose}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className="ld-arrivals"
        role="dialog"
        aria-modal="true"
        aria-label={t('Details and timetables')}
        style={drag.panelStyle}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="ld-arrivals__drag" {...drag.handleProps}>
          <div className="ld-arrivals__grabber" aria-hidden="true" />
          <header className="ld-arrivals__header">
            <div className="ld-arrivals__titles">
              <h2 className="ld-arrivals__title">{t('Details & Timetables')}</h2>
              {subtitle ? (
                <p className="ld-arrivals__subtitle" dir="auto">
                  {subtitle}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              className="ld-arrivals__close"
              aria-label={t('Close')}
              onClick={beginClose}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <Icon name="close" size={18} />
            </button>
          </header>
        </div>

        {fromName && toName ? (
          <div className="ld-arrivals__endpoints">
            <LegEndpoints from={fromName} to={toName} onSwitch={onSwitch} />
          </div>
        ) : null}

        <div className="ld-arrivals__section-title">{t('Upcoming Arrivals')}</div>
        <div className="ld-arrivals__list">
          {options.length === 0 ? (
            <div className="ld-arrivals__empty">{t('No upcoming arrivals at this stop.')}</div>
          ) : (
            options.map((g, i) => {
              const highlighted = selectedRoute
                ? sameCorridorRoute(g.route, selectedRoute)
                : i === 0;
              return (
                <DepartureOptionRow
                  key={`${g.route.index}-${g.headsign}-${g.next[0]?.tripId ?? i}`}
                  group={g}
                  highlighted={highlighted}
                  onSelect={onSelectRoute ? beginSelect : undefined}
                />
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
