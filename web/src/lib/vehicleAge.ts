/** Format how stale a live vehicle position is (Moovit Live Location "last updated"). */

import type { ArrivalConfidence } from '../types';
import { t } from './i18n';

/** Keep in sync with arrivalAccuracy.ts / server arrivalAccuracy.js */
const GPS_HIGH_SEC = 120;
const GPS_MEDIUM_SEC = 240;
const GPS_LOW_SEC = 420;
/** Keep in sync with FEED_DELIVERY_SEC in server/src/arrivalAccuracy.js */
const FEED_DELIVERY_SEC = 150;

/**
 * GPS age that sets the colour: how old the fix was when MOT answered, plus any time the
 * feed is later than its normal 1-2.5 min delivery. Without feedAt: plain age.
 */
export function signalAgeSec(timestampMs: number, nowMs = Date.now(), feedAtMs?: number): number {
  if (feedAtMs == null || !Number.isFinite(feedAtMs)) return (nowMs - timestampMs) / 1000;
  return (
    Math.max(0, feedAtMs - timestampMs) / 1000 +
    Math.max(0, nowMs - feedAtMs - FEED_DELIVERY_SEC * 1000) / 1000
  );
}

export function formatVehicleAge(timestampMs: number, nowMs = Date.now()): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return t('no signal');
  const ageSec = Math.max(0, Math.round((nowMs - timestampMs) / 1000));
  if (ageSec < 5) return t('just now');
  if (ageSec < 60) return t('{n}s ago', { n: ageSec });
  const ageMin = Math.floor(ageSec / 60);
  if (ageMin < 60) return t('{n}m ago', { n: ageMin });
  return t('{n}h ago', { n: Math.floor(ageMin / 60) });
}

/** Fresh enough to treat as a live tracking ping (green tier). */
export function isVehicleFresh(
  timestampMs: number,
  nowMs = Date.now(),
  maxAgeSec = GPS_HIGH_SEC
): boolean {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return false;
  return nowMs - timestampMs <= maxAgeSec * 1000;
}

/** Map marker confidence from GPS age (Moovit G/Y/R). */
export function confidenceFromAge(
  timestampMs: number | null | undefined,
  nowMs = Date.now(),
  feedAtMs?: number
): ArrivalConfidence {
  if (!Number.isFinite(timestampMs) || !timestampMs || timestampMs <= 0) return 'none';
  const ageSec = signalAgeSec(timestampMs, nowMs, feedAtMs);
  if (ageSec <= GPS_HIGH_SEC) return 'high';
  if (ageSec <= GPS_MEDIUM_SEC) return 'medium';
  if (ageSec <= GPS_LOW_SEC) return 'low';
  return 'none';
}
