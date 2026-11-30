/** Relative luminance of a #rrggbb colour (WCAG). */
export function luminance(hex: string): number {
  const n = parseInt(hex.replace('#', ''), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/** Text colour for a solid fill: white or the darkest ink, whichever reads better (WCAG contrast). */
export function inkOn(fill: string, ink = '#0F1216'): string {
  const l = luminance(fill);
  const white = 1.05 / (l + 0.05);
  const dark = (l + 0.05) / (luminance(ink) + 0.05);
  return white >= dark ? '#ffffff' : ink;
}
