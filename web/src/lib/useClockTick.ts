/**
 * Re-render every `intervalMs` (and when the app comes back to the foreground) so
 * countdowns computed from "now" keep moving while a screen stays open.
 * Returns the tick time in ms; use it as a memo dependency.
 */

import { useEffect, useState } from 'react';

export function useClockTick(intervalMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const id = window.setInterval(tick, intervalMs);
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [intervalMs]);
  return now;
}
