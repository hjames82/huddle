import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { pushRecentEmoji, type CustomEmoji } from '@huddle/shared';
import { api } from '../lib/api';
import { useSocketEvent } from './socket';
import { useFileKey } from '../lib/useFileKey';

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
  imageUrl: (e) => api.customEmojiUrl(e),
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

  const fileKey = useFileKey(); // scale: custom emoji images are signed URLs
  const value = useMemo<EmojiState>(
    () => ({
      custom,
      customByName: new Map(custom.map((e) => [e.name, e])),
      recent,
      noteUsed,
      refresh,
      imageUrl: (e) => api.customEmojiUrl(e),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [custom, recent, noteUsed, refresh, fileKey],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useEmoji() {
  return useContext(Ctx);
}
