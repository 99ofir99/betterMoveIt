import { describe, expect, it } from 'vitest';
import { journeyLegColors, DEFAULT_BUS_LINE } from './journeyLegColors';
import { operatorColor } from './operatorColor';
import type { Journey } from '../types';

const bus = (agencyId: string) =>
  ({ mode: 'transit', route: { typeName: 'bus', agencyId, color: null } }) as unknown as Journey['legs'][number];
const walk = { mode: 'walk' } as unknown as Journey['legs'][number];

describe('journeyLegColors', () => {
  it('uses the operator colour per ride', () => {
    const c = journeyLegColors([walk, bus('5'), walk, bus('15')]);
    expect(c).toEqual([undefined, operatorColor({ agencyId: '5' }), undefined, operatorColor({ agencyId: '15' })]);
  });

  it('gives two rides of the same operator different colours', () => {
    const c = journeyLegColors([bus('15'), walk, bus('15'), bus('15')]);
    expect(c[0]).toBe(operatorColor({ agencyId: '15' }));
    expect(new Set([c[0], c[2], c[3]]).size).toBe(3);
  });

  it('falls back to teal for unknown operators, still distinct', () => {
    const c = journeyLegColors([bus('999'), bus('998')]);
    expect(c[0]).toBe(DEFAULT_BUS_LINE);
    expect(c[1]).not.toBe(DEFAULT_BUS_LINE);
  });

  it('ignores generic GTFS orange in favour of the operator colour', () => {
    const orangeBus = {
      mode: 'transit',
      route: { typeName: 'bus', agencyId: '3', color: '#FF9933' },
    } as unknown as Journey['legs'][number];
    expect(journeyLegColors([orangeBus])[0]).toBe(operatorColor({ agencyId: '3' }));
  });
});
