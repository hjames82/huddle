import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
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
import { api } from './api';
import { subscribe } from './bus';
import { useStore } from './store';

export const draftKey = (channelId: string, parentId?: string | null) => `${channelId}|${parentId ?? ''}`;

/** Drafts, scheduled messages, reminders, slash commands and presence for the selected workspace. */
function useCommandsValue() {
  const { state, actions } = useStore();
  const wid = state.workspace?.id ?? null;
  const [drafts, setDrafts] = useState<Map<string, Draft>>(new Map());
  const [draftsReady, setDraftsReady] = useState(false);
  const [scheduled, setScheduled] = useState<ScheduledMessage[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [commands, setCommands] = useState<CommandInfo[]>(BUILTIN_COMMANDS);
  const [ephemerals, setEphemerals] = useState<Ephemeral[]>([]);
  const [now, setNow] = useState(() => new Date());
  const tz = useMemo(() => localTimeZone(), []);
  const widRef = useRef(wid);
  widRef.current = wid;
  const saving = useRef(new Map<string, number>());

  const refreshScheduled = useCallback(async () => {
    if (!wid) return;
    const r = await api.listScheduled(wid);
    if (widRef.current === wid) setScheduled(r.scheduled);
  }, [wid]);
  const refreshReminders = useCallback(async () => {
    if (!wid) return;
    const r = await api.listReminders(wid);
    if (widRef.current === wid) setReminders(r.reminders);
  }, [wid]);

  useEffect(() => {
    setDrafts(new Map());
    setDraftsReady(false);
    setScheduled([]);
    setReminders([]);
    setEphemerals([]);
    if (!wid) return;
    api
      .listDrafts(wid)
      .then((r) => widRef.current === wid && setDrafts(new Map(r.drafts.map((d) => [draftKey(d.channelId, d.parentId), d]))))
      .catch(() => {})
      .finally(() => setDraftsReady(true));
    refreshScheduled().catch(() => {});
    refreshReminders().catch(() => {});
    api.listCommands(wid).then((r) => setCommands(r.commands)).catch(() => {});
    api.updateAvailability(wid, { timezone: tz }).catch(() => {});
  }, [wid, tz, refreshScheduled, refreshReminders]);

  useEffect(() => {
    const i = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(i);
  }, []);

  const setDraft = useCallback((key: string, d: Draft | null) => {
    setDrafts((m) => {
      const n = new Map(m);
      if (d) n.set(key, d);
      else n.delete(key);
      return n;
    });
  }, []);

  const saveDraft = useCallback(
    (channelId: string, parentId: string | null, body: string) => {
      if (!wid) return;
      const key = draftKey(channelId, parentId);
      setDraft(key, body.trim() ? { id: key, workspaceId: wid, channelId, parentId, body, updatedAt: new Date().toISOString() } : null);
      const seq = (saving.current.get(key) ?? 0) + 1;
      saving.current.set(key, seq);
      api
        .saveDraft(wid, { channelId, parentId, body })
        .then((r) => saving.current.get(key) === seq && setDraft(key, r.draft))
        .catch(() => {});
    },
    [wid, setDraft],
  );

  const addEphemeral = useCallback((e: Ephemeral) => setEphemerals((l) => (l.some((x) => x.id === e.id) ? l : [...l.slice(-19), e])), []);
  const dismissEphemeral = useCallback((id: string) => setEphemerals((l) => l.filter((e) => e.id !== id)), []);
  const runCommand = useCallback(
    async (channelId: string, parentId: string | null, text: string): Promise<CommandResponse> => {
      const r = await api.runCommand(wid!, { channelId, parentId, text });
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
  const upsertReminder = useCallback((r: Reminder) => setReminders((l) => [...l.filter((x) => x.id !== r.id), r]), []);
  const removeReminder = useCallback((id: string) => setReminders((l) => l.filter((x) => x.id !== id)), []);

  // Realtime: my other devices, job results, command replies.
  useEffect(() => {
    const mine = (w: string) => w === widRef.current;
    const offs = [
      subscribe('draft.updated', (p) => mine(p.workspaceId) && setDraft(draftKey(p.channelId, p.parentId), p.draft)),
      subscribe('scheduled.updated', (p) => mine(p.workspaceId) && upsertScheduled(p.scheduled)),
      subscribe('scheduled.removed', (p) => mine(p.workspaceId) && removeScheduled(p.id)),
      subscribe('reminder.updated', (p) => mine(p.workspaceId) && upsertReminder(p.reminder)),
      subscribe('reminder.removed', (p) => mine(p.workspaceId) && removeReminder(p.id)),
      subscribe('command.ephemeral', (p) => mine(p.ephemeral.workspaceId) && addEphemeral(p.ephemeral)),
    ];
    return () => offs.forEach((f) => f());
  }, [setDraft, upsertScheduled, removeScheduled, upsertReminder, removeReminder, addEphemeral]);

  // A bot (or brand-new member) wrote to us: load names.
  const membersRef = useRef(state.members);
  membersRef.current = state.members;
  useEffect(
    () =>
      subscribe('message.created', (p) => {
        if (p.message.workspaceId === widRef.current && !membersRef.current[p.message.userId]) actions.refreshMembers().catch(() => {});
      }),
    [actions],
  );

  const presence = useCallback(
    (userId: string | undefined, online: boolean) => {
      const m = userId ? state.members[userId] : undefined;
      if (m?.isBot) return { active: false, dnd: false, label: 'Bot', bot: true };
      return { ...presenceOf(m, online, now), bot: false };
    },
    [state.members, now],
  );

  return {
    drafts,
    draftsReady,
    saveDraft,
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
  };
}

export type CommandsState = ReturnType<typeof useCommandsValue>;
const Ctx = createContext<CommandsState | null>(null);

export function CommandsProvider({ children }: { children: React.ReactNode }) {
  const value = useCommandsValue();
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCommands(): CommandsState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useCommands outside CommandsProvider');
  return v;
}
export function useOptionalCommands() {
  return useContext(Ctx);
}
