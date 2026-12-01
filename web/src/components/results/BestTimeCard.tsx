/** Moovit "Find the best time to leave" card — presentational; bars come from lib/bestTime. */

import { useMemo } from 'react';
import { computeBestTimeBars } from '../../lib/bestTime';
import { journeyLiveKeys, liveJourney } from '../../lib/liveJourney';
import { journeyHasDeparted } from '../../lib/journeyStale';
import { useTripLiveVersion, useWatchTripLive } from '../../lib/tripLive';
import { useClockTick } from '../../lib/useClockTick';
import { Icon } from '../icons/Icon';
import type { BestTimeCardProps } from './types';
import { t } from '../../lib/i18n';

export function BestTimeCard({ journeys, onDismiss }: BestTimeCardProps) {
  // Live times, like the cards below: a late bus is placed at the time it really leaves,
  // and an option that already left is not a "time to leave" (12:47 offered at 12:56).
  useWatchTripLive(journeys.flatMap((j) => journeyLiveKeys(j)));
  const version = useTripLiveVersion();
  const tick = useClockTick();
  const bars = useMemo(
    () => computeBestTimeBars(journeys.map((j) => liveJourney(j)).filter((j) => !journeyHasDeparted(j))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [journeys, version, tick]
  );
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
