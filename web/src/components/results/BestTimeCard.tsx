/** Moovit "Find the best time to leave" card — presentational; bars come from lib/bestTime. */

import { useMemo } from 'react';
import { computeBestTimeBars } from '../../lib/bestTime';
import { Icon } from '../icons/Icon';
import type { BestTimeCardProps } from './types';
import { t } from '../../lib/i18n';

export function BestTimeCard({ journeys, onDismiss }: BestTimeCardProps) {
  const bars = useMemo(() => computeBestTimeBars(journeys), [journeys]);
  if (bars.length < 2) return null;
  // Late at night the bars are tomorrow morning's trips: say so, once in the title
  // when they share a day, else under each time that is not today.
  const sharedDay = bars.every((b) => b.day === bars[0].day) ? bars[0].day : '';

  return (
    <section className="best-time-card" aria-label={t("Best time to leave")}>
      <header className="best-time-card__head">
        <h2 className="best-time-card__title">
          {t("Find the best time to leave")}
          {sharedDay ? <span className="best-time-card__day">{sharedDay}</span> : null}
        </h2>
        <button
          type="button"
          className="best-time-card__dismiss"
          onClick={onDismiss}
          aria-label={t("Dismiss best time to leave")}
        >
          <Icon name="close" size={18} />
        </button>
      </header>
      <p className="best-time-card__caption">
        {sharedDay
          ? t("These trips leave {day}. Taller bar = shorter trip.", { day: sharedDay })
          : t("Shorter trips are taller. Leave around the highlighted bar.")}
      </p>
      <ul className="best-time-card__chart">
        {bars.map((bar) => (
          <li
            key={bar.id}
            className={`best-time-card__col ${bar.isBest ? 'is-best' : ''}`}
            title={t('Leave {time} · {n} min', { time: bar.label, n: bar.durationMin })}
          >
            <span className="best-time-card__value">{bar.isBest ? t('{n}m', { n: bar.durationMin }) : ''}</span>
            <span className="best-time-card__track">
              <span className="best-time-card__bar" style={{ height: `${Math.round(bar.height * 100)}%` }} />
            </span>
            <span className="best-time-card__label">
              {bar.label}
              {!sharedDay && bar.day ? <span className="best-time-card__bar-day">{bar.day}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
