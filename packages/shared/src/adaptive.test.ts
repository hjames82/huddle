import { describe, expect, it } from 'vitest';
import { computeSplit, FOLD_GUTTER, foldFromHinge, gridColumns, horizontalFoldBand, isWide, LIST_PANE_MAX, LIST_PANE_MIN, widthClass } from './adaptive';

// iPhone Duo (points): outer 466x678; inner 669x951 portrait, 951x669 landscape.
const OUTER = { width: 466, height: 678 };
const INNER_P = { width: 669, height: 951 };
const INNER_L = { width: 951, height: 669 };
const IPHONE = { width: 390, height: 844 };

describe('size classes', () => {
  it('outer display and normal iPhones are compact; the inner display is regular', () => {
    expect(widthClass(OUTER.width)).toBe('compact');
    expect(widthClass(IPHONE.width)).toBe('compact');
    expect(widthClass(INNER_P.width)).toBe('regular');
    expect(widthClass(INNER_L.width)).toBe('regular');
    expect(isWide(599)).toBe(false);
    expect(isWide(600)).toBe(true);
  });
});

describe('fold from hinge', () => {
  it('reports no fold unless partially open', () => {
    expect(foldFromHinge(null, INNER_L)).toBeNull();
    expect(foldFromHinge({ status: 'fullyOpen' }, INNER_L)).toBeNull();
    expect(foldFromHinge({ status: 'closed' }, OUTER)).toBeNull();
    expect(foldFromHinge({ status: 'unknown' }, OUTER)).toBeNull();
  });
  it('is vertical at the midline of a landscape window, horizontal in a portrait one', () => {
    expect(foldFromHinge({ status: 'partiallyOpen' }, INNER_L, INNER_L)).toEqual({ orientation: 'vertical', x: 475.5, width: FOLD_GUTTER });
    expect(foldFromHinge({ status: 'partiallyOpen' }, INNER_P, INNER_P)).toEqual({ orientation: 'horizontal', y: 475.5, height: FOLD_GUTTER });
  });
  it('ignores the fold when the window does not cover the screen (split screen)', () => {
    expect(foldFromHinge({ status: 'partiallyOpen' }, { width: 475, height: 669 }, INNER_L)).toBeNull();
  });
});

describe('two-pane split', () => {
  it('clamps the list pane without a fold', () => {
    expect(computeSplit(951).listWidth).toBe(342);
    expect(computeSplit(669).listWidth).toBe(LIST_PANE_MIN);
    expect(computeSplit(1366).listWidth).toBe(LIST_PANE_MAX);
    expect(computeSplit(951).atFold).toBe(false);
  });
  it('puts the divider on a vertical fold and keeps both panes out of it', () => {
    const fold = foldFromHinge({ status: 'partiallyOpen' }, INNER_L, INNER_L);
    const s = computeSplit(951, 0, fold);
    expect(s.atFold).toBe(true);
    expect(s.gutter).toBe(FOLD_GUTTER);
    expect(s.listWidth).toBe(Math.round(475.5 - FOLD_GUTTER / 2));
    // detail starts after the fold band
    expect(s.listWidth + s.gutter).toBeGreaterThanOrEqual(475.5 + FOLD_GUTTER / 2 - 1);
  });
  it('accounts for a container that does not start at the window edge', () => {
    const fold = { orientation: 'vertical' as const, x: 475.5, width: FOLD_GUTTER };
    expect(computeSplit(900, 51, fold).listWidth).toBe(Math.round(475.5 - 51 - FOLD_GUTTER / 2));
  });
  it('falls back to the normal split when the fold would make a pane too narrow', () => {
    const fold = { orientation: 'vertical' as const, x: 200, width: FOLD_GUTTER };
    expect(computeSplit(951, 0, fold).atFold).toBe(false);
  });
  it('ignores a horizontal fold for the split but reports its band', () => {
    const fold = foldFromHinge({ status: 'partiallyOpen' }, INNER_P, INNER_P);
    expect(computeSplit(669, 0, fold).atFold).toBe(false);
    expect(horizontalFoldBand(fold, 0, 951)).toEqual({ top: 475.5 - 12, bottom: 475.5 + 12 });
    expect(horizontalFoldBand(fold, 600, 300)).toBeNull();
  });
});

describe('grid columns', () => {
  it('fits tiles to the window', () => {
    expect(gridColumns(390 - 32, 160)).toBe(2);
    expect(gridColumns(951 - 32, 160, 4)).toBe(4);
    expect(gridColumns(100, 160)).toBe(1);
  });
});
