/**
 * Adaptive layout math for the mobile app (iPhone Duo, Android foldables, tablets, landscape).
 * Pure functions, so they can be unit-tested without React Native. Layout decisions use the
 * size of the app's WINDOW, never the device idiom or the interface orientation: on iPhone Duo
 * the inner display ignores supported orientations and the window resizes continuously as the
 * device opens, closes and rotates.
 */

/** Window width (pt/dp) from which the app shows two panes (list + detail): a "regular" width. */
export const REGULAR_WIDTH = 600;
/** Max width of forms, settings, sheets and other text-heavy single-column content. */
export const READABLE_WIDTH = 640;
/** Max width of the message composer (and its row of controls) on wide windows. */
export const COMPOSER_MAX_WIDTH = 760;
/** Bottom sheets wider than this float centred instead of spanning the window. */
export const SHEET_MAX_WIDTH = 560;
/** List (leading) pane width bounds, when no fold decides it. */
export const LIST_PANE_MIN = 300;
export const LIST_PANE_MAX = 420;
/** Smallest a pane may get when the fold decides the split; narrower and we ignore the fold. */
export const PANE_MIN = 260;
/**
 * Width kept free around a vertical fold when the device is partially folded. Neither pane draws
 * content or controls in it. The hinge API reports angle and status, not the fold's exact frame,
 * so this is a conservative band centred on the window's midline.
 */
export const FOLD_GUTTER = 24;

export type SizeClass = 'compact' | 'regular';

export function widthClass(width: number): SizeClass {
  return width >= REGULAR_WIDTH ? 'regular' : 'compact';
}

export function isWide(width: number): boolean {
  return widthClass(width) === 'regular';
}

export type HingeStatusLike = 'closed' | 'partiallyOpen' | 'fullyOpen' | 'unknown';

/** A fold (division) crossing the window, in window coordinates. */
export type Fold =
  | { orientation: 'vertical'; x: number; width: number }
  | { orientation: 'horizontal'; y: number; height: number };

/**
 * Where the fold crosses the window, if it does.
 *
 * Only a partially open hinge divides the display into two areas that controls must stay out of
 * ('fullyOpen' is flat: one continuous screen; 'closed' / 'unknown' mean the app is on the outer
 * display or the window does not span the fold). The fold runs across the long side of a
 * book-style inner display, so it is vertical in a landscape-shaped window and horizontal in a
 * portrait-shaped one. The window must cover (nearly) the whole screen for the midline to be the
 * fold; in split-screen multitasking we can't tell, so no fold is reported.
 */
export function foldFromHinge(
  hinge: { status: HingeStatusLike } | null | undefined,
  win: { width: number; height: number },
  screen?: { width: number; height: number },
): Fold | null {
  if (!hinge || hinge.status !== 'partiallyOpen') return null;
  if (win.width <= 0 || win.height <= 0) return null;
  if (screen) {
    const sw = Math.max(screen.width, screen.height);
    const sh = Math.min(screen.width, screen.height);
    const ww = Math.max(win.width, win.height);
    const wh = Math.min(win.width, win.height);
    if (ww < sw * 0.9 || wh < sh * 0.9) return null;
  }
  if (win.width >= win.height) return { orientation: 'vertical', x: win.width / 2, width: FOLD_GUTTER };
  return { orientation: 'horizontal', y: win.height / 2, height: FOLD_GUTTER };
}

export type Split = {
  /** Width of the leading (list) pane. */
  listWidth: number;
  /** Space between the panes: a hairline normally, the fold band when folded. */
  gutter: number;
  /** True when the fold decided the split. */
  atFold: boolean;
};

/**
 * Two-pane split for a container `width` wide that starts at `x` in window coordinates.
 * With a vertical fold inside the container, the divider sits on the fold and the panes keep
 * clear of it; otherwise the list takes ~36% (clamped) and the detail gets the rest.
 */
export function computeSplit(width: number, x = 0, fold: Fold | null = null, hairline = 1): Split {
  if (fold && fold.orientation === 'vertical') {
    const local = fold.x - x;
    const left = local - fold.width / 2;
    const right = width - (local + fold.width / 2);
    if (left >= PANE_MIN && right >= PANE_MIN) return { listWidth: Math.round(left), gutter: fold.width, atFold: true };
  }
  const listWidth = Math.round(Math.min(LIST_PANE_MAX, Math.max(LIST_PANE_MIN, width * 0.36)));
  // Never squeeze the detail below a usable width (e.g. 600pt exactly).
  return { listWidth: Math.min(listWidth, Math.max(LIST_PANE_MIN, width - PANE_MIN - hairline)), gutter: hairline, atFold: false };
}

/**
 * For a horizontal fold, the band (in the container's coordinates) that fixed controls should
 * avoid, or null. Scrolling content may pass through it.
 */
export function horizontalFoldBand(fold: Fold | null, y = 0, height = Infinity): { top: number; bottom: number } | null {
  if (!fold || fold.orientation !== 'horizontal') return null;
  const top = fold.y - fold.height / 2 - y;
  const bottom = top + fold.height;
  if (bottom <= 0 || top >= height) return null;
  return { top, bottom };
}

/** Columns for a grid of tiles at least `minTile` wide (huddle video tiles, galleries). */
export function gridColumns(width: number, minTile: number, max = 4): number {
  return Math.max(1, Math.min(max, Math.floor(width / minTile)));
}
