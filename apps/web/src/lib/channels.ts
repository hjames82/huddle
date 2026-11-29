import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { Channel } from '@huddle/shared';
import { api } from './api';
import { useWorkspace } from '../state/workspace';

/**
 * Channels the viewer can see (their own + browsable public ones), used to show `<#id>` links
 * as #name and for `#` autocomplete. The browse list is fetched once per workspace, on demand.
 */
interface Entry {
  list: Channel[];
  state: 'idle' | 'loading' | 'done';
  listeners: Set<() => void>;
}
const entries = new Map<string, Entry>();
const entry = (wid: string) => {
  let e = entries.get(wid);
  if (!e) entries.set(wid, (e = { list: [], state: 'idle', listeners: new Set() }));
  return e;
};

function ensure(wid: string) {
  const e = entry(wid);
  if (e.state !== 'idle') return;
  e.state = 'loading';
  api
    .browseChannels(wid)
    .then((r) => {
      e.list = r.channels;
      e.state = 'done';
    })
    .catch(() => {
      e.state = 'idle';
    })
    .finally(() => e.listeners.forEach((l) => l()));
}

export interface ChannelDirectory {
  channels: { id: string; name: string; kind: Channel['kind']; topic: string }[];
  nameOf: (id: string) => string | undefined;
}

export function useChannelDirectory(load = true): ChannelDirectory {
  const { wid, channels } = useWorkspace();
  const e = entry(wid);
  const extra = useSyncExternalStore(
    (cb) => {
      e.listeners.add(cb);
      return () => e.listeners.delete(cb);
    },
    () => e.list,
  );
  useEffect(() => {
    if (load) ensure(wid);
  }, [load, wid]);
  return useMemo(() => {
    const map = new Map<string, ChannelDirectory['channels'][number]>();
    for (const c of [...extra, ...channels]) {
      if (c.kind === 'public' || c.kind === 'private') map.set(c.id, { id: c.id, name: c.name, kind: c.kind, topic: c.topic });
    }
    const list = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
    return { channels: list, nameOf: (id: string) => map.get(id)?.name };
  }, [extra, channels]);
}
