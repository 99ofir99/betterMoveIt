/**
 * Shared shell for the stop popups on the map (route stop dots, a live bus's stops).
 * Moovit-style card: stop icon + name + code on top with a real close button, the
 * line row, the arrival block, and a footer link to the stop's full arrivals board.
 */

import type { ReactNode } from 'react';
import { contrastText } from '../../lib/format';
import { BusIcon, ChevronRightIcon, TramIcon } from '../shared/icons';
import { t } from '../../lib/i18n';

export type StopPopupTag = 'board' | 'alight' | 'passed' | null;

export interface StopPopupCardProps {
  name: string;
  code?: string;
  /** Line colour and route type, for the stop icon. */
  lineColor: string;
  typeName?: string;
  lineLabel: string;
  headsign?: string;
  tag?: StopPopupTag;
  /** The arrival block (ArrivalEta + clock / notes). */
  children: ReactNode;
  onClose: () => void;
  /** Opens the stop's arrivals board; hidden when the stop has no real id. */
  onOpenStop?: () => void;
}

const TAG_TEXT: Record<Exclude<StopPopupTag, null>, string> = {
  board: 'Get on here',
  alight: 'Get off here',
  passed: 'Bus already passed',
};

function isRailLike(typeName?: string): boolean {
  const s = (typeName ?? '').toLowerCase();
  return s.includes('rail') || s.includes('tram') || s.includes('train') || s.includes('metro');
}

export function StopPopupCard({
  name,
  code,
  lineColor,
  typeName,
  lineLabel,
  headsign,
  tag,
  children,
  onClose,
  onOpenStop,
}: StopPopupCardProps) {
  const dir = typeof document !== 'undefined' ? document.documentElement.dir || 'ltr' : 'ltr';
  const fg = contrastText(lineColor);
  const Icon = isRailLike(typeName) ? TramIcon : BusIcon;

  return (
    <div className={`stop-pop${tag === 'passed' ? ' stop-pop--passed' : ''}`} dir={dir}>
      <div className="stop-pop__head">
        <span className="stop-pop__icon" style={{ background: lineColor, color: fg }} aria-hidden="true">
          <Icon size={16} />
        </span>
        <div className="stop-pop__title">
          <div className="stop-pop__name" dir="auto">
            {name}
          </div>
          {code || tag ? (
            <div className="stop-pop__meta">
              {code ? <span>{t('Stop {code}', { code })}</span> : null}
              {tag ? <span className={`stop-pop__tag stop-pop__tag--${tag}`}>{t(TAG_TEXT[tag])}</span> : null}
            </div>
          ) : null}
        </div>
        <button type="button" className="stop-pop__close" onClick={onClose} aria-label={t('Close')}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>

      <div className="stop-pop__body">
        <div className="stop-pop__line">
          <span className="stop-pop__chip" style={{ background: lineColor, color: fg }}>
            {lineLabel}
          </span>
          {headsign ? (
            <span className="stop-pop__headsign" dir="auto">
              {t('To {place}', { place: headsign })}
            </span>
          ) : null}
        </div>
        {children}
      </div>

      {onOpenStop ? (
        <button type="button" className="stop-pop__open" onClick={onOpenStop}>
          <span>{t('All arrivals at this stop')}</span>
          <ChevronRightIcon size={16} />
        </button>
      ) : null}
    </div>
  );
}

/** Time row: the shared arrival badge with the clock time beside it. */
export function StopPopupEta({ badge, clock, note }: { badge: ReactNode; clock?: string; note?: ReactNode }) {
  return (
    <div className="stop-pop__eta">
      <div className="stop-pop__eta-row">
        {badge}
        {clock ? <span className="stop-pop__clock">{clock}</span> : null}
      </div>
      {note ? <div className="stop-pop__note">{note}</div> : null}
    </div>
  );
}
