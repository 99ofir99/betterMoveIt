import { describe, expect, it } from 'vitest';
import { pickSpotlight } from './liveVehicleLayer';

const NEAR = { lat: 32.07, lon: 34.78 };

describe('pickSpotlight', () => {
  it('picks the geographically nearest buses', () => {
    const positions = [
      { id: 'far', lat: 32.1, lon: 34.8 },
      { id: 'near', lat: 32.071, lon: 34.781 },
      { id: 'mid', lat: 32.08, lon: 34.79 },
    ];
    expect(pickSpotlight(positions, NEAR, 2).map((p) => p.id)).toEqual(['near', 'mid']);
  });

  it('prefers journey-line ids even when a favourite is closer', () => {
    const positions = [
      { id: 'fav-close', lat: 32.0705, lon: 34.7805 },
      { id: 'trip-farther', lat: 32.075, lon: 34.785 },
    ];
    const picked = pickSpotlight(positions, NEAR, {
      preferIds: new Set(['trip-farther']),
      max: 3,
    });
    expect(picked.map((p) => p.id)).toEqual(['trip-farther']);
  });

  it('falls back to any bus when preferred lines are not reporting', () => {
    const positions = [
      { id: 'fav-close', lat: 32.0705, lon: 34.7805 },
      { id: 'other', lat: 32.09, lon: 34.8 },
    ];
    const picked = pickSpotlight(positions, NEAR, {
      preferIds: new Set(['missing-trip-bus']),
      max: 1,
    });
    expect(picked.map((p) => p.id)).toEqual(['fav-close']);
  });
});
