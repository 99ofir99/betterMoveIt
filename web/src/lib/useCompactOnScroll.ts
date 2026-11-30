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

    // Listen on the document (capture: scroll events don't bubble) instead of on one
    // sheet element. The results sheet unmounts and remounts when you switch tabs and
    // come back while the results panel stays "active"; a listener bound to the old
    // element then never fired again, so the header scrolled away and the compact
    // summary never appeared (empty band above the chips).
    let sheet: HTMLElement | null = null;
    let observed: Element | null = null;
    let raf = 0;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => check()) : null;

    const check = () => {
      const content = ref.current;
      const el = content?.closest<HTMLElement>(scroller) ?? null;
      sheet = el;
      // The browser can move scrollTop without a scroll event (content shrinks while
      // new results load and the old offset is clamped). Re-check on size changes,
      // re-observing whenever the content element is replaced.
      if (ro && content !== observed) {
        ro.disconnect();
        if (content) ro.observe(content);
        observed = content;
      }
      if (!el) return;
      const at = threshold?.();
      const top = el.scrollTop;
      setCompact((c) => (at != null ? top > at : nextCompact(c, top)));
    };

    const onScroll = (e: Event) => {
      const target = e.target;
      if (target === sheet || (target instanceof HTMLElement && target.matches(scroller) && ref.current && target.contains(ref.current))) {
        check();
      }
    };

    // Ref may not be committed on the first paint: poll a few frames until it is.
    let tries = 0;
    const firstCheck = () => {
      check();
      if (!sheet && tries++ < 60) raf = requestAnimationFrame(firstCheck);
    };
    firstCheck();
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });

    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('scroll', onScroll, { capture: true });
      ro?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- threshold reads refs
  }, [ref, active, scroller]);
  return compact;
}
