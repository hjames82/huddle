import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import { useOnReconnect } from '../lib/useReconnect';
import { useSocketEvent } from './socket';

interface ThreadsState {
  /** Followed threads with unread replies (sidebar badge). */
  unreadThreads: number;
  setUnreadThreads: (n: number) => void;
  refresh: () => void;
}

const Ctx = createContext<ThreadsState>({ unreadThreads: 0, setUnreadThreads: () => {}, refresh: () => {} });

/** Tracks the unread-threads count for one workspace, live across devices. */
export function ThreadsProvider({ wid, enabled, children }: { wid: string; enabled: boolean; children: ReactNode }) {
  const [unreadThreads, setUnreadThreads] = useState(0);
  const refresh = useCallback(() => {
    if (!enabled) return setUnreadThreads(0);
    api
      .unreadThreads(wid)
      .then((r) => setUnreadThreads(r.unreadThreads))
      .catch(() => {});
  }, [wid, enabled]);
  useEffect(refresh, [refresh]);
  useOnReconnect(refresh);
  useSocketEvent('thread.updated', (p) => {
    if (p.workspaceId === wid) setUnreadThreads(p.unreadThreads);
  });
  return <Ctx.Provider value={{ unreadThreads, setUnreadThreads, refresh }}>{children}</Ctx.Provider>;
}

export function useThreads() {
  return useContext(Ctx);
}
