import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureFavoriteLineGtfsIds, favoriteLineNeedsRefresh, loadFavorites, saveFavorites } from './favorites';
import { busBadgeColor, lineDisplayColor } from './lineColor';
import type { FavoriteLine, Line } from '../types';

const KEY = 'bmi.favorites.v1';

function bus(partial: Partial<Line> & Pick<Line, 'id' | 'index' | 'shortName'>): Line {
  return {
    longName: 'A–B',
    displayName: partial.shortName,
    type: 3,
    typeName: 'Bus',
    ...partial,
  };
}

function mockLocalStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  });
  vi.stubGlobal('window', {
    dispatchEvent: () => true,
  });
}

describe('ensureFavoriteLineGtfsIds', () => {
  beforeEach(() => {
    mockLocalStorage();
    localStorage.removeItem(KEY);
  });

  it('patches missing gtfsId when the published number still matches', async () => {
    const fav: FavoriteLine = {
      id: '10',
      line: bus({ id: '10', index: 10, shortName: '19', agencyId: '5' }),
    };
    saveFavorites({ places: [], stops: [], lines: [fav] });

    const changed = await ensureFavoriteLineGtfsIds(async () =>
      bus({ id: '10', index: 10, shortName: '19', agencyId: '5', gtfsId: '12345', oppositeGtfsId: '12346' }),
    );

    expect(changed).toBe(true);
    expect(loadFavorites().lines[0].line.gtfsId).toBe('12345');
    expect(loadFavorites().lines[0].line.oppositeGtfsId).toBe('12346');
  });

  it('refuses to bind a drifted route index to a different line number', async () => {
    const fav: FavoriteLine = {
      id: '10',
      line: bus({ id: '10', index: 10, shortName: '19', agencyId: '5' }),
    };
    saveFavorites({ places: [], stops: [], lines: [fav] });

    const changed = await ensureFavoriteLineGtfsIds(async () =>
      // Index 10 is now bus 82 after a GTFS rebuild.
      bus({ id: '10', index: 10, shortName: '82', agencyId: '5', gtfsId: '99982' }),
    );

    expect(changed).toBe(false);
    expect(loadFavorites().lines[0].line.gtfsId).toBeUndefined();
  });
});

describe('favourite line operator colour (old snapshots)', () => {
  beforeEach(() => {
    mockLocalStorage();
    localStorage.removeItem(KEY);
  });

  it('flags snapshots with no operator even when they already have a gtfsId', () => {
    expect(favoriteLineNeedsRefresh(bus({ id: '1', index: 1, shortName: '9', gtfsId: 'g1' }))).toBe(true);
    expect(
      favoriteLineNeedsRefresh(bus({ id: '1', index: 1, shortName: '9', gtfsId: 'g1', agencyId: '5' })),
    ).toBe(false);
    expect(
      favoriteLineNeedsRefresh(bus({ id: '1', index: 1, shortName: '9', gtfsId: 'g1', agency: 'דן' })),
    ).toBe(false);
  });

  it('back-fills the operator so Favourites shows the same colour as the map', async () => {
    const old = bus({ id: '7', index: 7, shortName: '9', gtfsId: 'g7' }); // saved before agencyId existed
    saveFavorites({ places: [], stops: [], lines: [{ id: '7', line: old }] });
    expect(busBadgeColor(loadFavorites().lines[0].line)).toBe('#12b5a8'); // teal fallback = the bug

    const changed = await ensureFavoriteLineGtfsIds(async () =>
      bus({ id: '7', index: 7, shortName: '9', gtfsId: 'g7', agencyId: '5', agency: 'דן' }),
    );

    expect(changed).toBe(true);
    const saved = loadFavorites().lines[0].line;
    expect(saved.agencyId).toBe('5');
    expect(busBadgeColor(saved)).toBe(lineDisplayColor({ typeName: 'bus', agencyId: '5', color: '#FF9933' }));
    expect(busBadgeColor(saved)).toBe('#082858');
  });

  it('does not rewrite favourites that are already complete', async () => {
    const full = bus({ id: '7', index: 7, shortName: '9', gtfsId: 'g7', agencyId: '5', agency: 'דן' });
    saveFavorites({ places: [], stops: [], lines: [{ id: '7', line: full }] });
    const fetchLine = vi.fn(async () => full);
    expect(await ensureFavoriteLineGtfsIds(fetchLine)).toBe(false);
    expect(fetchLine).not.toHaveBeenCalled();
  });
});
