import { describe, expect, it } from 'vitest';
import { mergePlaces, photonLabel, photonResults } from './photonDirect';

describe('photonDirect', () => {
  it('labels like the server', () => {
    expect(photonLabel({ name: 'ג׳ירף', street: 'דיזנגוף', housenumber: '50', city: 'תל אביב' })).toBe(
      'ג׳ירף, דיזנגוף 50, תל אביב'
    );
  });

  it('keeps Israeli results only', () => {
    const r = photonResults({
      features: [
        { properties: { name: 'A', countrycode: 'IL' }, geometry: { coordinates: [34.8, 32.1] } },
        { properties: { name: 'B', countrycode: 'JO' }, geometry: { coordinates: [35.9, 31.9] } },
      ],
    });
    expect(r.map((x) => x.name)).toEqual(['A']);
    expect(r[0]).toMatchObject({ kind: 'place', lat: 32.1, lon: 34.8 });
  });

  it('merges without near-duplicates, server results first', () => {
    const base = [{ kind: 'place' as const, name: 'server', lat: 32, lon: 34.8 }];
    const extra = [
      { kind: 'place' as const, name: 'same spot', lat: 32.0001, lon: 34.8001 },
      { kind: 'place' as const, name: 'other', lat: 32.1, lon: 34.9 },
    ];
    expect(mergePlaces(base, extra).map((x) => x.name)).toEqual(['server', 'other']);
  });
});
