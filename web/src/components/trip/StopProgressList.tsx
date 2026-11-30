/**
 * Moovit vertical stop rail — hollow circles along a teal spine, solid for
 * current / alight. Scrolls only inside the pager page (never the window).
 *
 * On a live ride (`position` given) a dot slides along the spine with the rider,
 * between the stop rows, instead of sitting on the last stop passed.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatClock12h } from '../../lib/format';
import type { IntermediateStop } from '../../types';
import type { StopProgressListProps } from './types';
import { t } from '../../lib/i18n';

export function StopProgressList({
  stops,
  cursor,
  position,
  atStop = true,
  showArrivalOnAlight = true,
}: StopProgressListProps) {
  const listRef = useRef<HTMLOListElement | null>(null);
  const currentRef = useRef<HTMLLIElement | null>(null);
  const last = stops.length - 1;
  const moving = position != null && last > 0;
  // Between two stops the next one is the row to watch.
  const focus = moving && !atStop ? Math.min(last, cursor + 1) : cursor;

  /** Centre of the moving dot, px from the top of the list. */
  const [dotY, setDotY] = useState<number | null>(null);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!moving || !list) {
      setDotY(null);
      return;
    }
    const measure = () => {
      const rows = list.querySelectorAll<HTMLElement>(':scope > .ld-stops__row');
      if (rows.length === 0) return;
      const p = Math.max(0, Math.min(rows.length - 1, position!));
      const i = Math.min(rows.length - 1, Math.floor(p));
      const j = Math.min(rows.length - 1, i + 1);
      const mid = (el: HTMLElement) => el.offsetTop + el.offsetHeight / 2;
      const y = mid(rows[i]!) + (mid(rows[j]!) - mid(rows[i]!)) * (p - i);
      setDotY(Math.round(y * 10) / 10);
    };
    measure();
    // Rows change height when names wrap (rotation, font size).
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(list);
    return () => ro?.disconnect();
  }, [moving, position, stops.length]);

  useEffect(() => {
    const row = currentRef.current;
    if (!row) return;
    // Scroll the pager page only — scrollIntoView was shifting ancestors and
    // blocking "pull down from body" sheet collapse.
    const scroller = row.closest('.ld-stage__page') as HTMLElement | null;
    if (!scroller) return;
    const sRect = scroller.getBoundingClientRect();
    const rRect = row.getBoundingClientRect();
    const pad = 12;
    if (rRect.top < sRect.top + pad) {
      scroller.scrollTop -= sRect.top + pad - rRect.top;
    } else if (rRect.bottom > sRect.bottom - pad) {
      scroller.scrollTop += rRect.bottom - (sRect.bottom - pad);
    }
  }, [focus]);

  if (stops.length === 0) return null;
  const progressPct =
    last <= 0 ? 0 : Math.max(0, Math.min(100, (cursor / last) * 100));
  // Spine starts 14px below the top of the list (see .ld-stops::before).
  const spineFill = moving && dotY != null ? `${Math.max(0, dotY - 14)}px` : `${progressPct}%`;

  return (
    <ol
      ref={listRef}
      className={moving ? 'ld-stops ld-stops--moving' : 'ld-stops'}
      aria-label={t("Stops on this ride")}
      style={{ ['--ld-stop-progress' as string]: spineFill }}
    >
      {stops.map((stop: IntermediateStop, i) => {
        const isAlight = i === last;
        const isCurrent = i === focus;
        const passed = moving ? i < focus && !(atStop && i === cursor) : i < cursor;

        // Moovit: hollow rings for upcoming / passed, solid for Now + alight.
        // With the moving dot, the dot itself marks "now".
        let mark = 'ld-stops__mark--hollow';
        if (isAlight || (isCurrent && !moving)) mark = 'ld-stops__mark--solid';
        else if (passed) mark = 'ld-stops__mark--hollow is-dim';

        return (
          <li
            key={`${stop.id}-${i}`}
            ref={isCurrent ? currentRef : undefined}
            className={[
              'ld-stops__row',
              isCurrent ? 'is-current' : '',
              passed ? 'is-passed' : '',
              isAlight ? 'is-alight' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            <span className={`ld-stops__mark ${mark}`} aria-hidden="true" />
            <span className="ld-stops__name">
              {stop.name}
              {isCurrent && moving && !atStop ? (
                <span className="ld-stops__live-tag ld-stops__live-tag--next">{t("Next stop")}</span>
              ) : isCurrent && !isAlight ? (
                <span className="ld-stops__live-tag">{t("Now")}</span>
              ) : null}
            </span>
            {showArrivalOnAlight && isAlight ? (
              <span className="ld-stops__time">{formatClock12h(stop.arrival)}</span>
            ) : null}
          </li>
        );
      })}
      {moving && dotY != null ? (
        <li
          className="ld-stops__dot"
          role="presentation"
          aria-hidden="true"
          style={{ top: `${dotY}px` }}
        />
      ) : null}
    </ol>
  );
}
