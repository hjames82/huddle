import { describe, expect, it } from 'vitest';
import { THEMES } from '@huddle/shared';
import { inkOn, luminance } from './contrast';

const ratio = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};

describe('inkOn', () => {
  it('keeps white on dark fills and switches to ink on light ones', () => {
    expect(inkOn('#0E7C6B')).toBe('#ffffff');
    expect(inkOn('#F2F2F2')).toBe('#0F1216');
  });
  it('gives readable text on every look’s accent and hot colour, light and dark', () => {
    for (const t of Object.values(THEMES))
      for (const p of [t.light, t.dark]) {
        expect(ratio(inkOn(p.accent), p.accent)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(inkOn(p.hot), p.hot)).toBeGreaterThanOrEqual(3);
      }
  });
});
