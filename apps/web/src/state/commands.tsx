import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  BUILTIN_COMMANDS,
  localTimeZone,
  presenceOf,
  type CommandInfo,
  type CommandResponse,
  type Draft,
  type Ephemeral,
  type Reminder,
  type ScheduledMessage,
} from '@huddle/shared';
import { api } from '../lib/api';
import { useWorkspace } from './workspace';
import { useSocketEvent } from './socket';

export const draftKey = (channelId: string, parentId?: string | null) => `${channelId}|${parentId ?? ''}`;

export interface CommandsState {
  drafts: Map<string, Draft>;
  draftsReady: boolean;
  saveDraft: (channelId: string, parentId: string | null, body: string) => void;
  deleteDraft: (d: Draft) => Promise<void>;
  scheduled: ScheduledMessage[];
  reminders: Reminder[];
  commands: CommandInfo[];
  ephemerals: Ephemeral[];
  dismissEphemeral: (id: string) => void;
  runCommand: (channelId: string, parentId: string | null, text: string) => Promise<CommandResponse>;
  refreshScheduled: () => Promise<void>;
  refreshReminders: () => Promise<void>;
  upsertScheduled: (s: ScheduledMessage) => void;
  removeScheduled: (id: string) => void;
  upsertReminder: (r: Reminder) => void;
  removeReminder: (id: string) => void;
  /** Presence as others should see it (manual away + DND), re-evaluated every 30s. */
  presence: (userId: string, online: boolean) => ReturnType<typeof presenceOf> & { bot?: boolean };
  now: Date;
  tz: string;
  /** Brief confirmation at the bottom of the screen. */
  toast: (text: string) => void;
}

const Ctx = createContext<CommandsState | null>(null);

export function useCommands() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useCommands outside CommandsProvider');
  return c;
}
/** For shared components (Avatar) that may render outside a workspace. */
export function useOptionalCommands() {
  return useContext(Ctx);
}

/** Drafts, scheduled messages, reminders, slash commands and presence for the open workspace. */
export function CommandsProvider({ children }: { children: ReactNode }) {
  const { wid, memberMap, refreshMembers } = useWorkspace();
  const [drafts, setDrafts] = useState<Map<string, Draft>>(new Map());
  const [draftsReady, setDraftsReady] = useState(false);
  const [scheduled, setScheduled] = useState<ScheduledMessage[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [commands, setCommands] = useState<CommandInfo[]>(BUILTIN_COMMANDS);
  const [ephemerals, setEphemerals] = useState<Ephemeral[]>([]);
  const [now, setNow] = useState(() => new Date());
  const tz = useMemo(() => localTimeZone(), []);
  const saving = useRef(new Map<string, number>());
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const toast = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((l) => [...l.slice(-2), { id, text }]);
    window.setTimeout(() => setToasts((l) => l.filter((x) => x.id !== id)), 4000);
  }, []);

  const refreshScheduled = useCallback(async () => setScheduled((await api.listScheduled(wid)).scheduled), [wid]);
  const refreshReminders = useCallback(async () => setReminders((await api.listReminders(wid)).reminders), [wid]);

  useEffect(() => {
    api
      .listDrafts(wid)
      .then((r) => setDrafts(new Map(r.drafts.map((d) => [draftKey(d.channelId, d.parentId), d]))))
      .catch(() => {})
      .finally(() => setDraftsReady(true));
    refreshScheduled().catch(() => {});
    refreshReminders().catch(() => {});
    api.listCommands(wid).then((r) => setCommands(r.commands)).catch(() => {});
    // Server uses this to read "tomorrow at 9am" in /remind and /dnd.
    api.updateAvailability(wid, { timezone: tz }).catch(() => {});
  }, [wid, tz, refreshScheduled, refreshReminders]);

  useEffect(() => {
    const i = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(i);
  }, []);

  const saveDraft = useCallback(
    (channelId: string, parentId: string | null, body: string) => {
      const key = draftKey(channelId, parentId);
      setDrafts((m) => {
        const n = new Map(m);
        if (body.trim()) n.set(key, { id: m.get(key)?.id ?? key, workspaceId: wid, channelId, parentId, body, updatedAt: new Date().toISOString() });
        else n.delete(key);
        return n;
      });
      const seq = (saving.current.get(key) ?? 0) + 1;
      saving.current.set(key, seq);
      api
        .saveDraft(wid, { channelId, parentId, body })
        .then((r) => {
          // Ignore responses for saves that a newer one has superseded.
          if (saving.current.get(key) !== seq) return;
          setDrafts((m) => {
            const n = new Map(m);
            if (r.draft) n.set(key, r.draft);
            else n.delete(key);
            return n;
          });
        })
        .catch(() => {});
    },
    [wid],
  );

  const deleteDraft = useCallback(
    async (d: Draft) => {
      await api.saveDraft(wid, { channelId: d.channelId, parentId: d.parentId, body: '' });
      setDrafts((m) => {
        const n = new Map(m);
        n.delete(draftKey(d.channelId, d.parentId));
        return n;
      });
    },
    [wid],
  );

  const addEphemeral = useCallback((e: Ephemeral) => {
    setEphemerals((l) => (l.some((x) => x.id === e.id) ? l : [...l.slice(-19), e]));
  }, []);
  const dismissEphemeral = useCallback((id: string) => setEphemerals((l) => l.filter((e) => e.id !== id)), []);

  const runCommand = useCallback(
    async (channelId: string, parentId: string | null, text: string) => {
      const r = await api.runCommand(wid, { channelId, parentId, text });
      if (r.ephemeral) addEphemeral(r.ephemeral);
      return r;
    },
    [wid, addEphemeral],
  );

  const upsertScheduled = useCallback((s: ScheduledMessage) => {
    setScheduled((l) => {
      const rest = l.filter((x) => x.id !== s.id);
      return s.status === 'sent' ? rest : [...rest, s].sort((a, b) => a.sendAt.localeCompare(b.sendAt));
    });
  }, []);
  const removeScheduled = useCallback((id: string) => setScheduled((l) => l.filter((x) => x.id !== id)), []);
  const upsertReminder = useCallback((r: Reminder) => {
    setReminders((l) => [...l.filter((x) => x.id !== r.id), r]);
  }, []);
  const removeReminder = useCallback((id: string) => setReminders((l) => l.filter((x) => x.id !== id)), []);

  // Other devices of mine keep these in sync.
  useSocketEvent('draft.updated', ({ workspaceId, channelId, parentId, draft }) => {
    if (workspaceId !== wid) return;
    const key = draftKey(channelId, parentId);
    setDrafts((m) => {
      const n = new Map(m);
      if (draft) n.set(key, draft);
      else n.delete(key);
      return n;
    });
  });
  useSocketEvent('scheduled.updated', ({ workspaceId, scheduled: s }) => workspaceId === wid && upsertScheduled(s));
  useSocketEvent('scheduled.removed', ({ workspaceId, id }) => workspaceId === wid && removeScheduled(id));
  useSocketEvent('reminder.updated', ({ workspaceId, reminder }) => workspaceId === wid && upsertReminder(reminder));
  useSocketEvent('reminder.removed', ({ workspaceId, id }) => workspaceId === wid && removeReminder(id));
  useSocketEvent('command.ephemeral', ({ ephemeral }) => ephemeral.workspaceId === wid && addEphemeral(ephemeral));

  // A bot (or new member) we haven't loaded yet just wrote to us — fetch names.
  const membersTimer = useRef<number | undefined>(undefined);
  useSocketEvent('message.created', ({ message }) => {
    if (message.workspaceId !== wid || memberMap.has(message.userId)) return;
    window.clearTimeout(membersTimer.current);
    membersTimer.current = window.setTimeout(() => refreshMembers().catch(() => {}), 300);
  });

  const presence = useCallback(
    (userId: string, online: boolean) => {
      const m = memberMap.get(userId);
      return m?.isBot ? { active: false, dnd: false, label: 'Bot', bot: true } : presenceOf(m, online, now);
    },
    [memberMap, now],
  );

  const value: CommandsState = {
    drafts,
    draftsReady,
    saveDraft,
    deleteDraft,
    scheduled,
    reminders,
    commands,
    ephemerals,
    dismissEphemeral,
    runCommand,
    refreshScheduled,
    refreshReminders,
    upsertScheduled,
    removeScheduled,
    upsertReminder,
    removeReminder,
    presence,
    now,
    tz,
    toast,
  };
  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className="toast">
            {t.text}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
