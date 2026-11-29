/**
 * Plain-text helpers for content from outside (emails, feeds): HTML → readable text without ever
 * keeping markup, and XML entity decoding. Output is meant for Huddle's markup parser, which never
 * renders HTML, so the goal here is legibility — safety comes from never emitting HTML at all.
 */

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', copy: '©', reg: '®',
  trade: '™', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', bull: '•', middot: '·', euro: '€', pound: '£', laquo: '«', raquo: '»',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (all, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '';
    }
    return NAMED[e.toLowerCase()] ?? all;
  });
}

/** HTML → text: scripts/styles dropped, blocks become line breaks, links become "text (url)". */
export function htmlToText(html: string, maxLen = 40_000): string {
  let s = html.slice(0, 2_000_000);
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<(script|style|head|title|template|noscript|svg|iframe|object)\b[\s\S]*?<\/\1\s*>/gi, '');
  s = s.replace(/<a\b[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi, (_a, d1, d2, d3, inner) => {
    const href = decodeEntities(String(d1 ?? d2 ?? d3 ?? '')).trim();
    const text = inner.replace(/<[^>]*>/g, '').trim();
    if (!/^https?:\/\//i.test(href)) return text;
    const t = decodeEntities(text);
    return !t || t === href ? ` ${href} ` : `${t} (${href})`;
  });
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<li\b[^>]*>/gi, '\n• ');
  s = s.replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre|table|ul|ol|section|article|header|footer)\s*>/gi, '\n');
  s = s.replace(/<(p|div|h[1-6]|tr|blockquote|pre|table|ul|ol|section|article|header|footer)\b[^>]*>/gi, '\n');
  s = s.replace(/<\/t[dh]\s*>/gi, '\t');
  s = s.replace(/<[^>]*>/g, '');
  s = s.replace(/<[^>]*$/, '');
  s = decodeEntities(s);
  s = s.replace(/\r\n?/g, '\n').replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n');
  s = s.trim();
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

export function truncate(s: string, n: number) {
  const v = s.replace(/\s+/g, ' ').trim();
  return v.length > n ? `${v.slice(0, n - 1).trimEnd()}…` : v;
}

/** Text safe to put inside [label](url): no brackets or line breaks. */
export function linkLabel(s: string, n = 200) {
  return truncate(s.replace(/[[\]]/g, (c) => (c === '[' ? '(' : ')')), n);
}
