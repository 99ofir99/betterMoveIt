import { describe, expect, it } from 'vitest';
import { pickMapJourney } from './mapJourney';
import type { Journey } from '../types';

const J = (id: string) => ({ id, legs: [] }) as unknown as Journey;

describe('pickMapJourney', () => {
  const trip = J('trip');
  const planned = J('planned');

  it('draws the running trip in Live Directions even when the planner is empty (chip -> expand)', () => {
    expect(pickMapJourney({ tripLive: true, tripJourney: trip, onDirectionsTab: true, plannedJourney: null })).toBe(trip);
  });

  it('draws the running trip, not an unrelated planned search', () => {
    expect(pickMapJourney({ tripLive: true, tripJourney: trip, onDirectionsTab: true, plannedJourney: planned })).toBe(trip);
  });

  it('draws the trip for a trip started from a line page (never planned)', () => {
    expect(pickMapJourney({ tripLive: true, tripJourney: trip, onDirectionsTab: true, plannedJourney: null })).toBe(trip);
  });

  it('keeps the planner journey while browsing results (minimised chip or no trip)', () => {
    expect(pickMapJourney({ tripLive: false, tripJourney: trip, onDirectionsTab: true, plannedJourney: planned })).toBe(planned);
    expect(pickMapJourney({ tripLive: false, tripJourney: null, onDirectionsTab: true, plannedJourney: planned })).toBe(planned);
  });

  it('draws nothing off the Directions tab unless a trip is live', () => {
    expect(pickMapJourney({ tripLive: false, tripJourney: trip, onDirectionsTab: false, plannedJourney: planned })).toBeNull();
  });
});
