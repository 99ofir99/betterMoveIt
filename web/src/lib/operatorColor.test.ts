import { describe, expect, it } from 'vitest';
import { operatorColor, sharedOperatorColor } from './operatorColor';

describe('operatorColor', () => {
  it('maps MOT agency ids to distinct colours', () => {
    const ids = ['3', '5', '15', '18', '25', '16'];
    const colors = ids.map((agencyId) => operatorColor({ agencyId }));
    expect(colors.every(Boolean)).toBe(true);
    expect(new Set(colors).size).toBe(ids.length);
  });

  it('falls back to the Hebrew agency name, longest match first', () => {
    expect(operatorColor({ agency: 'דן' })).toBe(operatorColor({ agencyId: '5' }));
    expect(operatorColor({ agency: 'דן בדרום' })).toBe(operatorColor({ agencyId: '31' }));
    expect(operatorColor({ agency: 'אלקטרה אפיקים תחבורה' })).toBe(operatorColor({ agencyId: '4' }));
    expect(operatorColor({ agencyId: '5' })).toBe('#082858'); // Dan — navy (Moovit screenshot)
    expect(operatorColor({ agencyId: '16' })).toBe('#003878'); // Superbus — navy
    expect(operatorColor({ agencyId: '15' })).toBe('#f09830'); // Metropoline — orange
    expect(operatorColor({ agencyId: '34' })).toBe('#40a898'); // Tnufa — teal (not yellow)
  });

  it('returns undefined for unknown operators', () => {
    expect(operatorColor({ agencyId: '999' })).toBeUndefined();
    expect(operatorColor({ agency: 'Sample Bus Co' })).toBeUndefined();
    expect(operatorColor(undefined)).toBeUndefined();
  });

  it('bundles share a colour only when all lines have the same operator', () => {
    expect(sharedOperatorColor([{ agencyId: '5' }, { agencyId: '5' }])).toBe(operatorColor({ agencyId: '5' }));
    expect(sharedOperatorColor([{ agencyId: '5' }, { agencyId: '3' }])).toBeUndefined();
  });
});
