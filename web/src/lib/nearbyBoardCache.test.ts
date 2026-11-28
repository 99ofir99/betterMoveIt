import { beforeEach, describe, expect, it } from 'vitest';
import {
  NEARBY_CACHE_MAX_AGE_MS,
  _resetNearbyBoardMemory,
  ageBoard,
  readNearbyBoard,
  saveNearbyBoard,
  usableNearbyBoard,
  type NearbyBoardSnapshot,
} from './nearbyBoardCache';
import type { NearbyStopBoard } from '../types';

const dep = (line: string, ...mins: number[]) => ({
  route: { shortName: line } as never,
  headsign: 'x',
  minutes: mins[0] ?? null,
  next: mins.map((m, i) => ({ minutes: m, departure: 0, tripId: i })),
});
const NOW = 1_800_000_000_000;
const here = { lat: 31.9985, lon: 34.946 };
const board = (): NearbyStopBoard[] => [
  { id: '1', name: 'A', lat: 0, lon: 0, distance: 80, departures: [dep('13', 3, 20), dep('500', 8)] } as NearbyStopBoard,
];
const snap = (over: Partial<NearbyBoardSnapshot> = {}): NearbyBoardSnapshot => ({
  origin: here,
  stops: board(),
  savedAt: NOW - 5 * 60_000,
  ...over,
});

describe('ageBoard', () => {
  it('counts down, drops buses that left and re-sorts', () => {
    const [s] = ageBoard(board(), 5 * 60_000);
    expect(s.departures!.map((d) => [d.route.shortName, d.minutes])).toEqual([
      ['500', 3],
      ['13', 15],
    ]);
  });
});

describe('usableNearbyBoard', () => {
  it('reuses a recent board made close by', () => {
    expect(usableNearbyBoard(snap(), { lat: 31.999, lon: 34.946 }, NOW)).not.toBeNull();
  });
  it('ignores a board made far away', () => {
    expect(usableNearbyBoard(snap(), { lat: 32.01, lon: 34.946 }, NOW)).toBeNull();
  });
  it('ignores an old board', () => {
    expect(usableNearbyBoard(snap({ savedAt: NOW - NEARBY_CACHE_MAX_AGE_MS - 1 }), here, NOW)).toBeNull();
  });
});

describe('save / read', () => {
  beforeEach(() => _resetNearbyBoardMemory());
  it('round-trips through memory', () => {
    saveNearbyBoard(snap());
    expect(readNearbyBoard()?.stops[0].id).toBe('1');
  });
});
