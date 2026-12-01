/**
 * Installed app on Android: right after the keyboard closes (and sometimes when the
 * app comes back to the front) the page can stay laid out for a taller screen than
 * the one showing, so everything pinned to the bottom (tab bar, sheets) sits partly
 * under the phone's own navigation bar until the browser catches up.
 *
 * While the visible area is a little shorter than the layout, the app box is sized to
 * the visible area and becomes the frame for its fixed children (tab bar, sheets).
 * A large gap is the keyboard itself, which should keep covering the bottom.
 */

/** Visible area shorter than the layout by this much or more is the keyboard. */
const KEYBOARD_GAP_PX = 150;

/** Pure: pixels the layout runs past the visible area, or 0 when it should be left alone. */
export function viewportGap(layoutHeight: number, visibleHeight: number, offsetTop: number): number {
  const gap = Math.round(layoutHeight - (visibleHeight + offsetTop));
  if (gap < 2 || gap >= KEYBOARD_GAP_PX) return 0;
  return gap;
}

/** iPhone / iPad (iPadOS reports itself as a Mac with touch). */
export function isAppleMobile(ua: string, maxTouchPoints: number): boolean {
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
}

/**
 * Pure: how many pixels short of the physical screen the installed iPhone app's
 * layout is, or 0. iOS 26 lays a home-screen web app out shorter than the screen
 * by about the status-bar height, so everything pinned to the bottom (tab bar,
 * sheets) floats above a black band. Safari tabs are not affected.
 */
export function iosStandaloneGap(
  layoutHeight: number,
  layoutWidth: number,
  screenWidth: number,
  screenHeight: number,
): number {
  const portrait = layoutHeight >= layoutWidth;
  const full = portrait ? Math.max(screenWidth, screenHeight) : Math.min(screenWidth, screenHeight);
  const gap = Math.round(full - layoutHeight);
  return gap >= 8 && gap <= 120 ? gap : 0;
}

function isStandalone(): boolean {
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true
  );
}

/** Installed iPhone app: stretch the app box to the full screen height. */
function installIosStandaloneFix(): void {
  if (!isStandalone()) return;
  const root = document.documentElement;
  const update = () => {
    const h = Math.min(window.innerHeight, root.clientHeight || window.innerHeight);
    const gap = iosStandaloneGap(h, window.innerWidth, screen.width, screen.height);
    if (gap > 0) {
      root.style.setProperty('--ios-full-h', `${h + gap}px`);
      root.style.setProperty('--ios-gap-h', `${gap}px`);
      root.classList.add('ios-gap');
    } else {
      root.classList.remove('ios-gap');
    }
  };
  window.addEventListener('resize', update);
  window.addEventListener('orientationchange', () => window.setTimeout(update, 300));
  document.addEventListener('visibilitychange', update);
  update();
}

export function installVisualViewportFix(): void {
  // The Android fix below is wrong on iPhone: there the visible area is reported shorter
  // than the layout even with no keyboard, so it shrank the app (black strip under the tab
  // bar) and its GPU layer blurred the search box. iPhone gets its own fix.
  if (isAppleMobile(navigator.userAgent, navigator.maxTouchPoints || 0)) {
    installIosStandaloneFix();
    return;
  }
  const vv = window.visualViewport;
  if (!vv) return;
  const root = document.documentElement;
  let raf = 0;
  const update = () => {
    raf = 0;
    // Pinch zoom pans the visible area on purpose; leave it alone.
    if (vv.scale > 1.01) {
      root.classList.remove('vv-gap');
      return;
    }
    const gap = viewportGap(window.innerHeight, vv.height, vv.offsetTop);
    if (gap > 0) {
      root.style.setProperty('--vv-h', `${Math.round(vv.height)}px`);
      root.classList.add('vv-gap');
    } else {
      root.classList.remove('vv-gap');
    }
  };
  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(update);
  };
  vv.addEventListener('resize', schedule);
  vv.addEventListener('scroll', schedule);
  window.addEventListener('resize', schedule);
  document.addEventListener('visibilitychange', schedule);
  // The browser can settle late after the keyboard goes away; look again briefly.
  window.addEventListener('focusout', () => {
    for (const ms of [100, 400, 1000]) window.setTimeout(schedule, ms);
  });
  schedule();
}
