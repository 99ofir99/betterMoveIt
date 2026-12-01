import test from 'node:test';
import assert from 'node:assert/strict';
import { confidenceFromSignal, FEED_DELIVERY_SEC, signalAgeSec } from './arrivalAccuracy.js';

test('signalAgeSec without feed time is the plain age', () => {
  assert.equal(signalAgeSec(1_000_000, 1_150_000), 150);
});

test('normal raw-feed delivery delay does not age a fresh fix (green like Moovit)', () => {
  const feedAt = 10_000_000;
  const fix = feedAt - 25_000; // bus reported 25 s before MOT was asked
  const now = feedAt + 140_000; // our copy of that answer is 2:20 old, as usual
  assert.equal(signalAgeSec(fix, now, feedAt), 25);
  assert.equal(confidenceFromSignal(signalAgeSec(fix, now, feedAt)), 'high');
});

test('a feed later than normal still counts against the fix', () => {
  const feedAt = 10_000_000;
  const now = feedAt + (FEED_DELIVERY_SEC + 180) * 1000;
  assert.equal(signalAgeSec(feedAt - 20_000, now, feedAt), 200);
  assert.equal(confidenceFromSignal(signalAgeSec(feedAt - 20_000, now, feedAt)), 'medium');
});

test('a bus that stopped reporting goes orange even in a fresh feed', () => {
  const feedAt = 10_000_000;
  assert.equal(confidenceFromSignal(signalAgeSec(feedAt - 180_000, feedAt + 60_000, feedAt)), 'medium');
});
