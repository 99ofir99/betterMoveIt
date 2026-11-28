/**
 * "What line are you on?" sheet.
 * Rendered as an overlay inside .ld-shell when the user taps "Change" in
 * TransitRideCard. Visually matches Moovit's line-picker bottom sheet.
 */
import { useEffect, useRef } from 'react';
import { formatRailFinalCity } from '../../lib/lineCategory';
import { isHeavyRailRoute, railTrainNumber } from '../../lib/railLabel';
import { useAnimatedClose } from '../../lib/useAnimatedClose';
import { RouteBadge } from '../common/RouteBadge';
import { Icon } from '../icons/Icon';
import type { RouteInfo } from '../../types';
import { t } from '../../lib/i18n';
import { operatorColor } from '../../lib/operatorColor';

export interface LinePickerProps {
  alternatives: RouteInfo[];
  onPick: (route: RouteInfo) => void;
  onClose: () => void;
}

/** Ignore backdrop dismiss from the same tap that opened the picker. */
const OPEN_GUARD_MS = 400;

export function LinePicker({ alternatives, onPick, onClose }: LinePickerProps) {
  const afterCloseRef = useRef<() => void>(() => onClose());
  const openedAtRef = useRef(0);
  const { closing, requestClose, closeClassName } = useAnimatedClose(() => {
    afterCloseRef.current();
  });

  useEffect(() => {
    openedAtRef.current = Date.now();
  }, []);

  if (alternatives.length === 0) return null;

  const beginClose = () => {
    if (closing) return;
    if (Date.now() - openedAtRef.current < OPEN_GUARD_MS) return;
    afterCloseRef.current = () => onClose();
    requestClose();
  };

  const beginPick = (route: RouteInfo) => {
    if (closing) return;
    afterCloseRef.current = () => onPick(route);
    requestClose();
  };

  return (
    <div
      className={`ld-line-picker-backdrop ${closeClassName}`.trim()}
      role="presentation"
      onClick={beginClose}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className="ld-line-picker"
        role="dialog"
        aria-modal="true"
        aria-label={t('Choose your line')}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <div className="ld-line-picker__header">
          <span className="ld-line-picker__title">{t('What line are you on?')}</span>
          <button
            type="button"
            className="ld-line-picker__close"
            aria-label={t('Close line picker')}
            onClick={beginClose}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        <ul className="ld-line-picker__list" role="listbox" aria-label={t('Available lines')}>
          {alternatives.map((route) => (
            <li
              key={`${route.index}-${route.shortName}`}
              role="option"
              aria-selected={false}
            >
              <button
                type="button"
                className="ld-line-picker__row"
                onClick={() => beginPick(route)}
              >
                <RouteBadge
                  label={railTrainNumber(route)}
                  typeName={route.typeName}
                  color={route.color}
                  accentColor={operatorColor(route)}
                />
                <span className="ld-line-picker__route-name">
                  {isHeavyRailRoute(route)
                    ? formatRailFinalCity(route.longName) || route.longName
                    : route.longName}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
