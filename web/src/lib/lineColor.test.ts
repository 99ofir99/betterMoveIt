import { describe, expect, it } from 'vitest';
import { busBadgeColor, DEFAULT_BUS_LINE, lineDisplayColor } from './lineColor';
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

describe('busBadgeColor (badge strip = map colour)', () => {
  it('equals lineDisplayColor for buses, whatever the GTFS colour', () => {
    for (const agencyId of ['3', '5', '15', '18', '34', '999']) {
      const line = { typeName: 'Bus', type: 3, agencyId, color: '#FF9933' };
      expect(busBadgeColor(line)).toBe(lineDisplayColor(line));
    }
  });

  it('treats GTFS type 3 as a bus even if typeName is not "bus"', () => {
    expect(busBadgeColor({ typeName: 'אוטובוס', type: 3, agencyId: '18' })).toBe(
      operatorColor({ agencyId: '18' }),
    );
  });

  it('is undefined for rail and tram (mode-styled badges)', () => {
    expect(busBadgeColor({ typeName: 'rail', type: 2 })).toBeUndefined();
    expect(busBadgeColor({ typeName: 'tram', type: 0 })).toBeUndefined();
  });
});
