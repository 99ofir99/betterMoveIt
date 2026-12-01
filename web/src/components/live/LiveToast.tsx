/**
 * Short answer after pressing "Live location": how many buses of the tracked
 * lines are now on the map, or that none is transmitting. Two short lines (status + which lines),
 * never truncated, dismisses itself — the bus markers themselves are the live display.
 */

import { useEffect } from 'react';
import { t } from '../../lib/i18n';
import type { LiveToastProps } from './types';

const AUTO_HIDE_MS = 4000;

export function LiveToast({ toast, lines, failed, onDismiss, onTurnOff }: LiveToastProps) {
  useEffect(() => {
    if (!toast || toast.count == null) return;
    const id = window.setTimeout(onDismiss, AUTO_HIDE_MS);
    return () => window.clearTimeout(id);
  }, [toast, onDismiss]);

  if (!toast) return null;
  const shown = lines.slice(0, 3).join(', ');
  const many = lines.length > 1;
  // Tevel lines read "R1" / "R3": count them as light rail trains, not buses.
  const tramOnly = lines.length > 0 && lines.every((l) => /^R\d/.test(l));
  const linesLabel = shown ? (many ? t('Lines {lines}', { lines: shown }) : t('Line {line}', { line: shown })) : '';
  let title: string;
  let detail = linesLabel;
  if (toast.count == null) {
    title = t('Looking for live buses…');
  } else if (toast.count === 0 && failed) {
    // The request itself failed: do not blame the buses.
    title = t('Could not load live locations');
    detail = t('Check your connection and try again');
  } else if (toast.count === 0) {
    title = t('No live location right now');
    detail = shown
      ? many
        ? t('Lines {lines} are not sending their location', { lines: shown })
        : t('Line {line} is not sending its location', { line: shown })
      : '';
  } else if (toast.count === 1) {
    title = tramOnly ? t('1 live light rail train on the map') : t('1 live bus on the map');
  } else {
    title = tramOnly
      ? t('{n} live light rail trains on the map', { n: toast.count })
      : t('{n} live buses on the map', { n: toast.count });
  }

  return (
    <div
      key={toast.key}
      className={`live-toast${toast.count === 0 ? ' live-toast--empty' : ''}`}
      role="status"
      aria-live="polite"
    >
      <span className="live-toast__dot" aria-hidden="true" />
      <span className="live-toast__text">
        <span className="live-toast__title">{title}</span>
        {detail ? <span className="live-toast__detail">{detail}</span> : null}
      </span>
      <button type="button" className="live-toast__off" onClick={onTurnOff}>
        {t('Turn off')}
      </button>
    </div>
  );
}
