import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatWhen, hasBroadcast, type AiCapability, type InboxItem, type SnoozePreset } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useOnReconnect } from '../lib/useReconnect';
import { useSocketEvent } from './socket';
import { useWorkspace } from './workspace';
import { useToast } from '../components/ui/Toast';
import { Icon } from '../components/ui/Icon';

interface Undo {
  id: number;
  text: string;
  keys: string[];
}

interface InboxState {
  items: InboxItem[];
  snoozed: InboxItem[];
  loaded: boolean;
  /** Items waiting (the Today badge). */
  count: number;
  ai: AiCapability;
  refresh: () => void;
  done: (keys: string[]) => Promise<void>;
  snooze: (keys: string[], when: { preset: SnoozePreset } | { until: string }) => Promise<void>;
  restore: (keys: string[]) => Promise<void>;
}

const NO_AI: AiCapability = { enabled: false, configured: false };
const Ctx = createContext<InboxState>({
  items: [],
  snoozed: [],
  loaded: false,
  count: 0,
  ai: NO_AI,
  refresh: () => {},
  done: async () => {},
  snooze: async () => {},
  restore: async () => {},
});

export const useInbox = () => useContext(Ctx);

/**
 * The Today list for one workspace, kept live: refetches (debounced) when something that could
 * add or clear an item happens, and applies Done / Snooze from your other devices instantly.
 */
export function InboxProvider({ children }: { children: ReactNode }) {
  const { wid, me, channels } = useWorkspace();
  const dmIds = useMemo(() => new Set(channels.filter((c) => c.kind === 'dm' || c.kind === 'group_dm').map((c) => c.id)), [channels]);
  const toast = useToast();
  const [items, setItems] = useState<InboxItem[]>([]);
  const [snoozed, setSnoozed] = useState<InboxItem[]>([]);
  const [ai, setAi] = useState<AiCapability>(NO_AI);
  const [loaded, setLoaded] = useState(false);
  const [undo, setUndo] = useState<Undo | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const undoTimer = useRef<number | undefined>(undefined);

  const load = useCallback(() => {
    api
      .inbox(wid)
      .then((r) => {
        setItems(r.items);
        setSnoozed(r.snoozed);
        setAi(r.ai);
        setLoaded(true);
      })
      .catch(() => {});
  }, [wid]);
  const refresh = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(load, 400);
  }, [load]);
  useEffect(() => {
    setLoaded(false);
    load();
    return () => window.clearTimeout(timer.current);
  }, [load]);
  useOnReconnect(load);

  // Things that can add or clear items.
  useSocketEvent('message.created', ({ message: m }) => {
    if (m.workspaceId !== wid || m.userId === me.userId) return;
    // Only what can create an item: DMs, mentions and @here/@channel. (Followed-thread replies
    // arrive as `thread.updated`.) An unknown channel may be a brand-new DM.
    if (!channels.some((c) => c.id === m.channelId) || dmIds.has(m.channelId) || m.mentions.includes(me.userId) || hasBroadcast(m.body)) refresh();
  });
  useSocketEvent('message.deleted', (p) => p.workspaceId === wid && refresh());
  useSocketEvent('channel.read', (p) => p.workspaceId === wid && refresh());
  useSocketEvent('channel.unread', (p) => p.workspaceId === wid && refresh());
  useSocketEvent('thread.updated', (p) => p.workspaceId === wid && refresh());
  useSocketEvent('reminder.updated', (p) => p.workspaceId === wid && refresh());
  useSocketEvent('reminder.removed', (p) => p.workspaceId === wid && refresh());
  useSocketEvent('workspace.updated', (p) => p.workspaceId === wid && refresh());
  useSocketEvent('inbox.updated', (p) => {
    if (p.workspaceId !== wid) return;
    if (p.change === 'done' || p.change === 'snoozed') {
      const gone = new Set(p.keys);
      setItems((l) => l.filter((i) => !gone.has(i.key)));
    }
    refresh();
  });

  const showUndo = useCallback((text: string, keys: string[]) => {
    const id = Date.now();
    setUndo({ id, text, keys });
    window.clearTimeout(undoTimer.current);
    undoTimer.current = window.setTimeout(() => setUndo((u) => (u?.id === id ? null : u)), 7000);
  }, []);

  const hideLocally = (keys: string[]) => {
    const gone = new Set(keys);
    setItems((l) => l.filter((i) => !gone.has(i.key)));
    setSnoozed((l) => l.filter((i) => !gone.has(i.key)));
  };

  const done = useCallback(
    async (keys: string[]) => {
      if (!keys.length) return;
      hideLocally(keys);
      try {
        await api.inboxDone(wid, keys);
        showUndo(keys.length > 1 ? `${keys.length} items marked done` : 'Marked done', keys);
      } catch (e) {
        toast(errMsg(e), 'error');
        load();
      }
    },
    [wid, showUndo, toast, load],
  );

  const snooze = useCallback(
    async (keys: string[], when: { preset: SnoozePreset } | { until: string }) => {
      if (!keys.length) return;
      hideLocally(keys);
      try {
        const r = await api.inboxSnooze(wid, keys, when);
        showUndo(`Snoozed until ${formatWhen(r.snoozedUntil)}`, keys);
        load();
      } catch (e) {
        toast(errMsg(e), 'error');
        load();
      }
    },
    [wid, showUndo, toast, load],
  );

  const restore = useCallback(
    async (keys: string[]) => {
      setUndo(null);
      try {
        await api.inboxRestore(wid, keys);
      } catch (e) {
        toast(errMsg(e), 'error');
      }
      load();
    },
    [wid, toast, load],
  );

  const value = useMemo(() => ({ items, snoozed, loaded, count: items.length, ai, refresh, done, snooze, restore }), [items, snoozed, loaded, ai, refresh, done, snooze, restore]);
  return (
    <Ctx.Provider value={value}>
      {children}
      {undo && (
        <div className="toasts undo-toasts" role="status" aria-live="polite">
          <div className="toast">
            <Icon name="checkCircle" size={16} />
            <span>{undo.text}</span>
            <button type="button" className="toast-action" onClick={() => restore(undo.keys)}>
              Undo
            </button>
            <button type="button" className="toast-x" aria-label="Dismiss" onClick={() => setUndo(null)}>
              <Icon name="close" size={14} />
            </button>
          </div>
        </div>
      )}
    </Ctx.Provider>
  );
}
