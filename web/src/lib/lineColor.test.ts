import { describe, expect, it } from 'vitest';
import { DEFAULT_BUS_LINE, lineDisplayColor } from './lineColor';
import { operatorColor } from './operatorColor';

describe('lineDisplayColor', () => {
  it('uses operator colour for buses even when GTFS colour is generic orange', () => {
    expect(
      lineDisplayColor({ typeName: 'bus', agencyId: '5', color: '#FF9933' })
    ).toBe(operatorColor({ agencyId: '5' }));
    expect(
      lineDisplayColor({ typeName: 'bus', agencyId: '18', color: '#FF9933' })
    ).toBe(operatorColor({ agencyId: '18' }));
  });

  it('falls back to teal for unknown bus operators', () => {
    expect(lineDisplayColor({ typeName: 'bus', agencyId: '999', color: '#FF9933' })).toBe(
      DEFAULT_BUS_LINE
    );
  });

  it('keeps feed / mode colours for rail and tram', () => {
    expect(lineDisplayColor({ typeName: 'tram', color: '#E53935' })).toBe('#E53935');
    expect(lineDisplayColor({ typeName: 'rail', color: null })).toMatch(/^#/);
  });
});
