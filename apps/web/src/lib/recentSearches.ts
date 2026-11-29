/** Recent searches per workspace (this browser only), shared by the top bar and the Search page. */
const MAX_RECENT = 8;
const key = (wid: string) => `huddle.recentSearches.${wid}`;

export function loadRecent(wid: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key(wid)) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
export function saveRecent(wid: string, list: string[]) {
  try {
    localStorage.setItem(key(wid), JSON.stringify(list.slice(0, MAX_RECENT)));
  } catch {
    /* private mode */
  }
}
/** Put `q` first and return the new list. */
export function pushRecent(wid: string, q: string): string[] {
  const list = [q, ...loadRecent(wid).filter((r) => r !== q)].slice(0, MAX_RECENT);
  saveRecent(wid, list);
  return list;
}
