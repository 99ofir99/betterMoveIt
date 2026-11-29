import { describe, expect, it } from 'vitest';
import { formatBundledLineLabel } from './bundledLineLabel';

describe('formatBundledLineLabel', () => {
  it('joins all lines with / like Moovit', () => {
    expect(
      formatBundledLineLabel([
        { shortName: '37' },
        { shortName: '66' },
        { shortName: '51' },
        { shortName: '50' },
        { shortName: '1' },
      ])
    ).toBe('37 / 66 / 51 / 50 / 1');
  });
});

describe('formatBundledLineLabel light rail', () => {
  it('orders light-rail lines as R1 / R3', () => {
    expect(
      formatBundledLineLabel([
        { displayName: 'R3', shortName: '3', type: 0, typeName: 'tram' },
        { displayName: 'R1', shortName: '1', type: 0, typeName: 'tram' },
      ])
    ).toBe('R1 / R3');
  });
  it('keeps bus order (next departure first)', () => {
    expect(
      formatBundledLineLabel([
        { shortName: '50', type: 3, typeName: 'bus' },
        { shortName: '40', type: 3, typeName: 'bus' },
      ])
    ).toBe('50 / 40');
  });
});
