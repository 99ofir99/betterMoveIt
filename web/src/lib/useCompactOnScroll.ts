/**
 * True once the nearest scrolling sheet has scrolled past `enterPx`; false again
 * only near the top (`exitPx`). The gap keeps the header from flickering while it
 * shrinks and the content moves under the finger.
 */

import { useEffect, useState, type RefObject } from 'react';

export function nextCompact(current: boolean, scrollTop: number, enterPx = 120, exitPx = 8): boolean {
  if (!current && scrollTop > enterPx) return true;
  if (current && scrollTop < exitPx) return false;
  return current;
}

/** @param active re-attach when the element appears (e.g. results panel shown). */
export function useCompactOnScroll(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  /** Scroll distance at which to compact; when given, no hysteresis is needed. */
  threshold?: () => number,
  scroller = '.sheet',
): boolean {
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    if (!active) {
      setCompact(false);
      return;
    }

    let el: HTMLElement | null = null;
    let raf = 0;
    let ro: ResizeObserver | null = null;

    const onScroll = () => {
      if (!el) return;
      const at = threshold?.();
      setCompact((c) => (at != null ? el!.scrollTop > at : nextCompact(c, el!.scrollTop)));
    };

    const attach = () => {
      el = ref.current?.closest<HTMLElement>(scroller) ?? null;
      if (!el) {
        // Ref not committed yet (first paint / remount) — try again next frame.
        raf = requestAnimationFrame(attach);
        return;
      }
      el.addEventListener('scroll', onScroll, { passive: true });
      onScroll();
      // The browser can move scrollTop without a scroll event (content shrinks while
      // new results load and the old offset is clamped), leaving the header stuck in
      // its compact state at the top. Re-check whenever the content changes size.
      ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onScroll) : null;
      if (ro && ref.current) ro.observe(ref.current);
    };

    attach();

    return () => {
      cancelAnimationFrame(raf);
      el?.removeEventListener('scroll', onScroll);
      ro?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- threshold reads refs
  }, [ref, active, scroller]);
  return compact;
}
