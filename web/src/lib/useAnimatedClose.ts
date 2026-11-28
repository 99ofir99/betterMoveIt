/**
 * Keep a bottom sheet mounted through an exit animation, then call onClose.
 * Add `closeClassName` ("is-closing") to the backdrop; CSS plays the out motion.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

/** Match `.ld-arrivals-sheet-out` / backdrop-out in styles.css. */
export const SHEET_CLOSE_MS = 280;

export function useAnimatedClose(onClose: () => void, durationMs = SHEET_CLOSE_MS) {
  const [closing, setClosing] = useState(false);
  const onCloseRef = useRef(onClose);
  const timerRef = useRef<number | null>(null);
  onCloseRef.current = onClose;

  useEffect(
    () => () => {
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const requestClose = useCallback(() => {
    if (timerRef.current != null) return;
    setClosing(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      onCloseRef.current();
    }, durationMs);
  }, [durationMs]);

  return {
    closing,
    requestClose,
    closeClassName: closing ? 'is-closing' : '',
  };
}
