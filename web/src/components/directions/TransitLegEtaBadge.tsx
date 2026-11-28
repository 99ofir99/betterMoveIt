/**
 * Visual — Moovit-colored leave minutes for a transit line in the trip preview.
 * Logic comes from useTransitLegEta; the look is the shared ArrivalEta badge.
 */

import { accuracyCaption, formatEtaLabel } from '../../lib/arrivalAccuracy';
import { ArrivalEta } from '../shared/ArrivalEta';
import type { TransitLegEtaBadgeProps } from './types';
import { t } from '../../lib/i18n';

export function TransitLegEtaBadge({ eta }: TransitLegEtaBadgeProps) {
  const confidence = eta.confidence ?? (eta.live ? 'high' : 'none');
  const source = eta.source ?? (eta.live ? 'live' : 'schedule');
  const label = eta.departed
    ? t('Departed')
    : formatEtaLabel(eta.minutes, {
        departureSec: eta.departure,
        nextDay: eta.nextDay,
      });

  return (
    <div className="itin__eta" title={accuracyCaption(confidence, source)}>
      <ArrivalEta
        variant="pill"
        size="lg"
        confidence={eta.departed ? 'none' : confidence}
        source={source}
        label={label}
        hideClock={eta.departed}
      />
    </div>
  );
}
