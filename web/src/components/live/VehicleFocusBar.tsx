/**
 * Floating card while one live bus's route is drawn on the map:
 * "Showing line 5 · To University" with a close button back to all lines.
 */

import type { VehicleRouteResponse } from '../../types';
import { contrastText } from '../../lib/format';
import { lineDisplayColor } from '../../lib/lineColor';
import { railTrainNumber } from '../../lib/railLabel';
import { t } from '../../lib/i18n';

export function VehicleFocusBar({
  route,
  error,
  onDismiss,
}: {
  route: VehicleRouteResponse | null;
  error: boolean;
  onDismiss: () => void;
}) {
  if (!route) {
    if (!error) return null;
    return (
      <div className="vfocus-bar vfocus-bar--error" role="status">
        <span className="vfocus-bar__text">{t('Couldn’t find this bus’s route')}</span>
      </div>
    );
  }
  const bg = lineDisplayColor(route.line);
  const label = railTrainNumber(route.line, route.headsign);
  return (
    <div className="vfocus-bar" role="status">
      <span className="vfocus-bar__chip" style={{ background: bg, color: contrastText(bg) }}>
        {label}
      </span>
      <span className="vfocus-bar__text">
        <span className="vfocus-bar__title">{t('Showing line {line}', { line: label })}</span>
        {route.headsign ? (
          <span className="vfocus-bar__detail" dir="auto">
            {t('To {place}', { place: route.headsign })}
          </span>
        ) : null}
      </span>
      <button type="button" className="vfocus-bar__close" onClick={onDismiss} aria-label={t('Back to all lines')}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
          <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}
