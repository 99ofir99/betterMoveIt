/**
 * One arrival-time look for the whole app (Moovit accuracy colours):
 *
 *   green  ((•  live GPS, accurate
 *   orange ((•  live GPS, fairly accurate
 *   red    ((•  live GPS, sparse signal (no update for 4+ min)
 *   red    !    the bus may have left its route
 *   grey   🕒   no live signal — the time comes from the timetable
 *
 * Variants: `pill` (boxed, itinerary / map), `text` (coloured text in lists),
 * `icon` (just the status glyph, for rows that print the time themselves).
 */

import type { ReactNode } from 'react';
import type { ArrivalConfidence, ArrivalSource } from '../../types';
import { accuracyCaption, confidenceClass, isLiveConfidence } from '../../lib/arrivalAccuracy';
import { ClockIcon, LiveSignalIcon } from './icons';
import { t } from '../../lib/i18n';

export interface ArrivalStatusIconProps {
  confidence: ArrivalConfidence;
  size?: number;
  /** Show the clock for timetable times (default true). */
  showClock?: boolean;
}

export function ArrivalStatusIcon({ confidence, size = 12, showClock = true }: ArrivalStatusIconProps) {
  if (confidence === 'off_route') {
    return (
      <span
        className="arr-eta__warn"
        style={{ width: size + 2, height: size + 2, fontSize: Math.max(9, size - 2) }}
        aria-label={t('Off route')}
        role="img"
      >
        !
      </span>
    );
  }
  if (isLiveConfidence(confidence)) {
    return <LiveSignalIcon size={size} className="arr-eta__icon arr-eta__icon--live" />;
  }
  if (!showClock) return null;
  return <ClockIcon size={size + 1} className="arr-eta__icon arr-eta__icon--clock" />;
}

export interface ArrivalEtaProps {
  confidence: ArrivalConfidence;
  source?: ArrivalSource;
  /** Already formatted time ("4 min", "18:05", "Departed"). */
  label: ReactNode;
  variant?: 'pill' | 'text' | 'icon';
  size?: 'sm' | 'md' | 'lg';
  /** Print the accuracy sentence under the time ("Arrival time is accurate"). */
  caption?: boolean;
  /** Hide the clock glyph for timetable times (tight rows). */
  hideClock?: boolean;
  className?: string;
}

const ICON_PX = { sm: 11, md: 12, lg: 14 } as const;

export function ArrivalEta({
  confidence,
  source = 'schedule',
  label,
  variant = 'text',
  size = 'md',
  caption = false,
  hideClock = false,
  className,
}: ArrivalEtaProps) {
  const acc = confidenceClass(confidence);
  const sentence = accuracyCaption(confidence, source);
  const icon = <ArrivalStatusIcon confidence={confidence} size={ICON_PX[size]} showClock={!hideClock} />;
  if (variant === 'icon') {
    return (
      <span className={['arr-eta', 'arr-eta--icon', acc, className].filter(Boolean).join(' ')} title={sentence}>
        {icon}
      </span>
    );
  }
  const body = (
    <span
      className={['arr-eta', `arr-eta--${variant}`, `arr-eta--${size}`, acc, caption ? '' : className]
        .filter(Boolean)
        .join(' ')}
      title={sentence}
      aria-label={typeof label === 'string' ? `${label}, ${sentence}` : sentence}
    >
      {icon}
      <span className="arr-eta__value">{label}</span>
    </span>
  );
  if (!caption) return body;
  return (
    <span className={['arr-eta-wrap', className].filter(Boolean).join(' ')}>
      {body}
      <span className={`arr-eta__caption ${acc}`}>{sentence}</span>
    </span>
  );
}
