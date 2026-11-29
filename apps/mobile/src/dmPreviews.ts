import { useCallback, useEffect, useRef, useState } from 'react';
import type { Channel, Message } from '@huddle/shared';
import { api } from './api';
import { useStore } from './store';
import { subscribe } from './bus';

/**
 * Latest message per DM for the DMs tab. Uses already-loaded messages when there are any,
 * otherwise fetches the newest one; new messages arriving over the socket update it live.
 */
export function useDmPreviews(dms: Channel[]) {
  const { state } = useStore();
  const wid = state.workspace?.id;
  const [latest, setLatest] = useState<Record<string, Message | null>>({});
  const fetched = useRef(new Set<string>());

  useEffect(() => {
    fetched.current = new Set();
    setLatest({});
  }, [wid]);

  const load = useCallback(
    (ids: string[]) => {
      if (!wid) return;
      for (const id of ids.slice(0, 40)) {
        fetched.current.add(id);
        api
          .listMessages(wid, id, { limit: 1 })
          .then((r) => setLatest((l) => ({ ...l, [id]: r.messages.at(-1) ?? null })))
          .catch(() => fetched.current.delete(id));
      }
    },
    [wid],
  );

  const key = dms.map((c) => c.id).join(',');
  useEffect(() => {
    load(dms.filter((c) => !fetched.current.has(c.id)).map((c) => c.id));
  }, [key, load]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(
    () =>
      subscribe('message.created', (p: { message: Message }) => {
        const m = p.message;
        if (m.workspaceId !== wid || (m.parentId && !m.alsoInChannel)) return;
        setLatest((l) => (m.channelId in l ? { ...l, [m.channelId]: m } : l));
      }),
    [wid],
  );

  return (c: Channel): Message | null | undefined => {
    const loaded = state.messages[c.id]?.items;
    const fromStore = loaded?.length ? loaded[loaded.length - 1] : undefined;
    const fetchedMsg = latest[c.id];
    if (fromStore && fetchedMsg) return fromStore.createdAt >= fetchedMsg.createdAt ? fromStore : fetchedMsg;
    return fromStore ?? fetchedMsg;
  };
}
