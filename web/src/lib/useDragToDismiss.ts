/**
 * Swipe-down-to-close for small modal bottom sheets (time picker, menus).
 * Spread `handleProps` on the grab area; `panelStyle` follows the finger.
 * Released past DISMISS_PX (or flicked down fast) slides off, then closes;
 * otherwise it springs back.
 */

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { SHEET_CLOSE_MS } from './useAnimatedClose';

const DISMISS_PX = 80;
const FLICK_PX_PER_MS = 0.6;

/** Pure decision, exported for tests. */
export function shouldDismiss(dy: number, ms: number): boolean {
  if (dy >= DISMISS_PX) return true;
  return dy > 20 && ms > 0 && dy / ms >= FLICK_PX_PER_MS;
}

export function useDragToDismiss(onClose: () => void) {
  const [dy, setDy] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const start = useRef<{ y: number; t: number; id: number } | null>(null);
  const onCloseRef = useRef(onClose);
  const timerRef = useRef<number | null>(null);
  onCloseRef.current = onClose;

  useEffect(
    () => () => {
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const onPointerDown = (e: PointerEvent<HTMLElement>) => {
    if (dismissing) return;
    start.current = { y: e.clientY, t: e.timeStamp, id: e.pointerId };
    setDragging(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    if (dismissing || !start.current || e.pointerId !== start.current.id) return;
    setDy(Math.max(0, e.clientY - start.current.y));
  };
  const finish = (e: PointerEvent<HTMLElement>) => {
    if (dismissing) return;
    const s = start.current;
    start.current = null;
    setDragging(false);
    if (!s) return;
    const moved = Math.max(0, e.clientY - s.y);
    if (shouldDismiss(moved, e.timeStamp - s.t)) {
      setDismissing(true);
      // Continue the finger drag off-screen, then unmount.
      const off = typeof window !== 'undefined' ? window.innerHeight : 800;
      setDy(Math.max(moved, off));
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        onCloseRef.current();
      }, SHEET_CLOSE_MS);
      return;
    }
    setDy(0);
  };

  const handleProps = {
    onPointerDown,
    onPointerMove,
    onPointerUp: finish,
    onPointerCancel: finish,
    style: { touchAction: 'none' } as CSSProperties,
  };
  const panelStyle: CSSProperties = {
    transform: dy ? `translateY(${dy}px)` : undefined,
    transition: dragging
      ? 'none'
      : `transform ${SHEET_CLOSE_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`,
  };
  return { handleProps, panelStyle, dismissing };
}
