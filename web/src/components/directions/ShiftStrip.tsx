/** Earlier ⟷ Later strip around the trip's departure–arrival window. */

import { formatClock12h } from '../../lib/format';
import { ChevronLeftIcon, ChevronRightIcon } from '../icons';
import type { ShiftStripProps } from './types';
import { t } from '../../lib/i18n';

export function ShiftStrip({
  departSeconds,
  arrivalSeconds,
  dayLabel,
  label,
  busy,
  onEarlier,
  onLater,
}: ShiftStripProps) {
  const text =
    label ??
    `${dayLabel ? `${dayLabel} ` : ''}${departSeconds != null ? formatClock12h(departSeconds) : ''} - ${
      arrivalSeconds != null ? formatClock12h(arrivalSeconds) : ''
    }`;
  const spinner = <span className="directions__shift-spinner" aria-hidden="true" />;
  return (
    <div className={`directions__shift${busy ? ' is-busy' : ''}`} aria-busy={busy ? true : undefined}>
      <button
        type="button"
        className={`directions__shift-btn${busy === -1 ? ' is-active' : ''}`}
        onClick={onEarlier}
        disabled={!!busy}
      >
        {busy === -1 ? spinner : <ChevronLeftIcon size={18} />}
        {t('Earlier')}
      </button>
      {/* Keyed on the text so a new trip's times fade in: the change is visible. */}
      <span key={text} className="directions__shift-range" aria-live="polite">
        {busy ? (busy < 0 ? t('Finding an earlier trip…') : t('Finding a later trip…')) : text}
      </span>
      <button
        type="button"
        className={`directions__shift-btn${busy === 1 ? ' is-active' : ''}`}
        onClick={onLater}
        disabled={!!busy}
      >
        {t('Later')}
        {busy === 1 ? spinner : <ChevronRightIcon size={18} />}
      </button>
    </div>
  );
}
