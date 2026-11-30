import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { pushRecentEmoji, type CustomEmoji } from '@huddle/shared';
import { api } from '../api';
import { kv } from '../storage';
import { subscribe as onSocket } from '../bus';

/**
 * Custom workspace emoji (fetched once per workspace and refreshed on `emoji.updated`) and the
 * person's recently used emoji (kept on the device).
 */
interface Entry {
  list: CustomEmoji[];
  state: 'idle' | 'loading' | 'done';
}
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};

function load(wid: string, force = false) {
  let e = entries.get(wid);
  if (!e) entries.set(wid, (e = { list: [], state: 'idle' }));
  if (e.state === 'loading' || (e.state === 'done' && !force)) return;
  e.state = 'loading';
  const entry = e;
  api
    .listCustomEmoji(wid)
    .then((r) => {
      entries.set(wid, { list: r.emoji, state: 'done' });
    })
    .catch(() => {
      entry.state = 'idle';
    })
    .finally(changed);
}

/** Refetch when the server says this workspace's custom emoji changed. */
export function invalidateCustomEmoji(wid: string) {
  load(wid, true);
}
onSocket('emoji.updated', (p: { workspaceId: string }) => invalidateCustomEmoji(p.workspaceId));

const EMPTY: CustomEmoji[] = [];

export function useCustomEmoji(wid: string | undefined) {
  const list = useSyncExternalStore(subscribe, () => (wid ? entries.get(wid)?.list ?? EMPTY : EMPTY));
  useEffect(() => {
    if (wid) load(wid);
  }, [wid]);
  return useMemo(() => ({ list, byName: new Map(list.map((e) => [e.name, e])) }), [list]);
}

export const customEmojiUri = (e: CustomEmoji) => api.customEmojiUrl(e); // scale: signed (see useFileKey)

// ---- recently used
const RECENT_KEY = 'huddle.emoji.recent';
let recent: string[] = [];
let recentLoaded = false;

function loadRecent() {
  if (recentLoaded) return;
  recentLoaded = true;
  kv.get(RECENT_KEY)
    .then((v) => {
      const parsed = JSON.parse(v ?? '[]');
      if (Array.isArray(parsed)) recent = parsed.filter((x) => typeof x === 'string').slice(0, 24);
      changed();
    })
    .catch(() => {});
}

export function noteEmojiUsed(emoji: string) {
  recent = pushRecentEmoji(recent, emoji);
  changed();
  kv.set(RECENT_KEY, JSON.stringify(recent)).catch(() => {});
}

export function useRecentEmoji(): string[] {
  useEffect(loadRecent, []);
  return useSyncExternalStore(subscribe, () => recent);
}
