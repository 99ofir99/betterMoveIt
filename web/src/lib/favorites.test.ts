import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureFavoriteLineGtfsIds, loadFavorites, saveFavorites } from './favorites';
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

  it('backfills missing agencyId even when gtfsId is already saved', async () => {
    const fav: FavoriteLine = {
      id: '10',
      line: bus({ id: '10', index: 10, shortName: '19', gtfsId: '12345' }),
    };
    saveFavorites({ places: [], stops: [], lines: [fav] });

    const changed = await ensureFavoriteLineGtfsIds(async () =>
      bus({ id: '10', index: 10, shortName: '19', agencyId: '5', agency: 'דן', gtfsId: '12345' }),
    );

    expect(changed).toBe(true);
    expect(loadFavorites().lines[0].line.agencyId).toBe('5');
    expect(loadFavorites().lines[0].line.agency).toBe('דן');
  });
});
