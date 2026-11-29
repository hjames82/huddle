import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Channel } from '@huddle/shared';
import { api } from '../api';
import { useStore } from '../store';

/**
 * Channels the person can see — their own plus browsable public ones — for showing `<#id>`
 * links as #name and for `#` autocomplete. The browse list is fetched once per workspace.
 */
const lists = new Map<string, { list: Channel[]; state: 'idle' | 'loading' | 'done' }>();
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};
const EMPTY: Channel[] = [];

function ensure(wid: string) {
  const e = lists.get(wid) ?? { list: [], state: 'idle' as const };
  if (e.state !== 'idle') return;
  lists.set(wid, { ...e, state: 'loading' });
  api
    .browseChannels(wid)
    .then((r) => lists.set(wid, { list: r.channels, state: 'done' }))
    .catch(() => lists.set(wid, { list: [], state: 'idle' }))
    .finally(() => listeners.forEach((l) => l()));
}

export interface DirChannel {
  id: string;
  name: string;
  kind: Channel['kind'];
  topic: string;
}

export function useChannelDirectory(load = true) {
  const { state } = useStore();
  const wid = state.workspace?.id;
  const extra = useSyncExternalStore(subscribe, () => (wid ? lists.get(wid)?.list ?? EMPTY : EMPTY));
  useEffect(() => {
    if (wid && load) ensure(wid);
  }, [wid, load]);
  return useMemo(() => {
    const map = new Map<string, DirChannel>();
    for (const c of [...extra, ...state.channels]) {
      if (c.kind === 'public' || c.kind === 'private') map.set(c.id, { id: c.id, name: c.name, kind: c.kind, topic: c.topic });
    }
    const channels = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
    return { channels, nameOf: (id: string) => map.get(id)?.name };
  }, [extra, state.channels]);
}
