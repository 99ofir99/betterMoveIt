import { describe, expect, it } from 'vitest';
import { iosStandaloneGap, isAppleMobile, viewportGap } from './visualViewportFix';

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

describe('isAppleMobile', () => {
  it('detects iPhone and iPad but not Android or desktop Mac', () => {
    expect(isAppleMobile('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5)).toBe(true);
    expect(isAppleMobile('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe(true);
    expect(isAppleMobile('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe(false);
    expect(isAppleMobile('Mozilla/5.0 (Linux; Android 14; Pixel 8)', 5)).toBe(false);
  });
});

describe('iosStandaloneGap', () => {
  it('reports the band under an installed iPhone app (layout short by the status bar)', () => {
    expect(iosStandaloneGap(812, 402, 402, 874)).toBe(62);
  });
  it('is 0 when the layout fills the screen, or in Safari with its toolbars', () => {
    expect(iosStandaloneGap(874, 402, 402, 874)).toBe(0);
    expect(iosStandaloneGap(700, 402, 402, 874)).toBe(0);
  });
  it('uses the short side in landscape', () => {
    expect(iosStandaloneGap(402, 874, 402, 874)).toBe(0);
  });
});
