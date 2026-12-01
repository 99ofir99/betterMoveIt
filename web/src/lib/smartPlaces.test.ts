import { describe, expect, it } from 'vitest';
import { combinePlaces } from './smartPlaces';
import { nameAndPlaceSplits, nameNearPlaceSearch, normalizePlaceQuery } from './placeQuery';

const P = (name: string, lat: number, lon: number) => ({ kind: 'place' as const, name, lat, lon });

describe('place query helpers', () => {
  it('normalises the iPhone geresh', () => {
    expect(normalizePlaceQuery('ג׳ירף  צומת סביון')).toBe("ג'ירף צומת סביון");
  });
  it('splits name and place, longest place first', () => {
    expect(nameAndPlaceSplits('ג׳ירף צומת סביון')[0]).toEqual({ name: "ג'ירף", place: 'צומת סביון' });
  });
  it('finds the branch near the junction', async () => {
    const res = await nameNearPlaceSearch('ג׳ירף צומת סביון', {
      anchor: async (p) => (p === 'צומת סביון' ? { lat: 32.033, lon: 34.8663, score: 100 } : null),
      near: async () => [P("ג'ירף, עופרה חזה", 32.035, 34.8651), P("ג'ירף, ראשון לציון", 31.98, 34.77)],
    });
    expect(res.map((r) => r.name)).toEqual(["ג'ירף, עופרה חזה · צומת סביון"]);
  });
});

describe('combinePlaces', () => {
  const near = [P("ג'ירף · צומת סביון", 32.035, 34.865)];
  it('puts name-near-place first when nothing matched the whole query', () => {
    const out = combinePlaces('ג׳ירף צומת סביון', {
      smart: { addresses: [], near },
      server: [],
      photon: [P('צומת שיח׳ ענבר, ירושלים', 31.78, 35.25)],
    });
    expect(out[0]!.name).toBe("ג'ירף · צומת סביון");
  });
  it('keeps a whole match first', () => {
    const out = combinePlaces('קניון עזריאלי', {
      smart: { addresses: [], near: [P('קניון גבעתיים · עזריאלי', 32.07, 34.81)] },
      server: [],
      photon: [P('קניון עזריאלי, מודיעין', 31.9, 35.0)],
    });
    expect(out.map((r) => r.name)).toEqual(['קניון עזריאלי, מודיעין', 'קניון גבעתיים · עזריאלי']);
  });
});
