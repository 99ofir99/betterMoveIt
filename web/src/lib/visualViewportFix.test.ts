import { describe, expect, it } from 'vitest';
import { viewportGap } from './visualViewportFix';

describe('viewportGap', () => {
  it('is 0 when the layout matches what is visible', () => {
    expect(viewportGap(892, 892, 0)).toBe(0);
    expect(viewportGap(892, 891, 0)).toBe(0);
  });
  it('reports a small gap (layout taller than the screen)', () => {
    expect(viewportGap(892, 843, 0)).toBe(49);
  });
  it('ignores the keyboard', () => {
    expect(viewportGap(892, 520, 0)).toBe(0);
  });
});
