import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nameAndPlaceSplits, nameNearPlaceSearch, normalizePlaceQuery } from './placeSplit.js';

test('geresh from the iPhone keyboard becomes an apostrophe', () => {
  assert.equal(normalizePlaceQuery('ג׳ירף  צומת סביון'), "ג'ירף צומת סביון");
});

test('splits name and place, longest place first', () => {
  assert.deepEqual(nameAndPlaceSplits('ג׳ירף צומת סביון'), [
    { name: "ג'ירף", place: 'צומת סביון' },
    { name: "ג'ירף צומת", place: 'סביון' },
  ]);
  assert.deepEqual(nameAndPlaceSplits('שוהם'), []);
});

test('finds the branch near the place, not the other branches', async () => {
  const anchors = { 'צומת סביון': { lat: 32.033, lon: 34.8663, score: 100, name: 'צומת סביון' }, סביון: { lat: 32.0497, lon: 34.8777, score: 100, name: 'סביון' } };
  const res = await nameNearPlaceSearch('ג׳ירף צומת סביון', {
    anchor: async (p) => anchors[p] ?? null,
    near: async () => [
      { kind: 'place', name: "ג'ירף, עופרה חזה, אונו הצעירה", lat: 32.035, lon: 34.8651 },
      { kind: 'place', name: "ג'ירף, שדרות משה דיין, ראשון לציון", lat: 31.9835, lon: 34.7711 },
      { kind: 'place', name: 'קפה אחר', lat: 32.0331, lon: 34.8664 },
    ],
  });
  assert.equal(res.length, 1);
  assert.match(res[0].name, /^ג'ירף, עופרה חזה.*· צומת סביון$/);
});

test('a whole-query match is recognised', async () => {
  const { matchesAllWords } = await import('./placeSplit.js');
  assert.equal(matchesAllWords('קניון עזריאלי מודיעין, לב העיר', 'קניון עזריאלי'), true);
  assert.equal(matchesAllWords("ג'ירף, עופרה חזה", 'ג׳ירף צומת סביון'), false);
});
