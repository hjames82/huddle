import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { pushRecentEmoji, type CustomEmoji } from '@huddle/shared';
import { api, tokenStore } from '../lib/api';
import { useSocketEvent } from './socket';

const RECENT_KEY = 'huddle.emoji.recent';

export interface EmojiState {
  custom: CustomEmoji[];
  customByName: Map<string, CustomEmoji>;
  /** Most recently used first: standard characters or `:custom:` tokens. */
  recent: string[];
  noteUsed: (emoji: string) => void;
  refresh: () => Promise<void>;
  imageUrl: (e: CustomEmoji) => string;
}

const empty: EmojiState = {
  custom: [],
  customByName: new Map(),
  recent: [],
  noteUsed: () => {},
  refresh: async () => {},
  imageUrl: (e) => api.customEmojiUrl(e, tokenStore.get()),
};

const Ctx = createContext<EmojiState>(empty);

function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 24) : [];
  } catch {
    return [];
  }
}

/** Custom workspace emoji (kept live over the socket) and the viewer's recently used emoji. */
export function EmojiProvider({ wid, children }: { wid: string; children: ReactNode }) {
  const [custom, setCustom] = useState<CustomEmoji[]>([]);
  const [recent, setRecent] = useState<string[]>(readRecent);

  const refresh = useCallback(async () => {
    const r = await api.listCustomEmoji(wid);
    setCustom(r.emoji);
  }, [wid]);

  useEffect(() => {
    setCustom([]);
    refresh().catch(() => {});
  }, [refresh]);

  useSocketEvent('emoji.updated', ({ workspaceId }) => {
    if (workspaceId === wid) refresh().catch(() => {});
  });

  const noteUsed = useCallback((emoji: string) => {
    setRecent((l) => {
      const next = pushRecentEmoji(l, emoji);
      try {
        localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const value = useMemo<EmojiState>(
    () => ({
      custom,
      customByName: new Map(custom.map((e) => [e.name, e])),
      recent,
      noteUsed,
      refresh,
      imageUrl: (e) => api.customEmojiUrl(e, tokenStore.get()),
    }),
    [custom, recent, noteUsed, refresh],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useEmoji() {
  return useContext(Ctx);
}
