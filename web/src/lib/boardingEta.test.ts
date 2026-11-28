import { describe, expect, it } from 'vitest';
import { bestBoardingMinutes, leaveEtasFromBoard } from './boardingEta';
import { formatEtaLabel } from './arrivalAccuracy';
import type { DepartureGroup, RouteInfo, TransitLeg } from '../types';

const route = { index: 4404, id: '4404', shortName: '577', displayName: '577' } as unknown as RouteInfo;

// Shoham junction at 23:30: the planned 23:44 bus (trip 125422) is live and early,
// the next one is at 00:29.
const board = [
  {
    route,
    headsign: 'Elad',
    next: [
      { minutes: 5, departure: 84936, tripId: 125422, live: true, confidence: 'medium', source: 'live' },
      { minutes: 59, departure: 88199, tripId: 125423, live: false, confidence: 'none', source: 'schedule' },
    ],
  },
] as unknown as DepartureGroup[];

const leg = { route, departure: 85440, tripIndex: 125422 } as unknown as TransitLeg;

describe('boarding ETA follows the planned bus', () => {
  it('uses the planned trip even when live GPS says it comes early', () => {
    const eta = bestBoardingMinutes(board, leg, undefined, 12);
    expect(eta?.departure).toBe(84936);
    expect(eta?.live).toBe(true);
  });

  it('never swaps in a later bus of the same line', () => {
    const missing = { ...leg, tripIndex: 999 } as TransitLeg;
    expect(bestBoardingMinutes(board, missing, undefined, 12)).toBeNull();
  });

  it('lists the planned trip first on journey cards', () => {
    const etas = leaveEtasFromBoard(board, [route], 3, 12, 125422);
    expect(etas.map((e) => e.departure)).toEqual([84936, 88199]);
  });

  it('keeps the old minute floor without a trip id', () => {
    const etas = leaveEtasFromBoard(board, [route], 3, 12);
    expect(etas.map((e) => e.departure)).toEqual([88199]);
  });
});

describe('tonight after midnight', () => {
  it('shows a bare clock for 00:29, not "Tomorrow"', () => {
    expect(formatEtaLabel(120, { departureSec: 88199 - 86400, nextDay: true })).not.toMatch(/Tomorrow/);
  });
  it('still says Tomorrow for a morning bus', () => {
    expect(formatEtaLabel(400, { departureSec: 6 * 3600, nextDay: true })).toMatch(/Tomorrow/);
  });
});
