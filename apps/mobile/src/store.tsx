import React, { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef } from 'react';
import { AppState } from 'react-native';
import { io, type Socket } from 'socket.io-client';
import {
  hasBroadcast,
  inChannelTimeline,
  mergeMessage,
  PENDING_ID_PREFIX,
  type Channel,
  type ClientToServerEvents,
  type Member,
  type Message,
  type Reaction,
  type ServerToClientEvents,
  type User,
  type WorkspaceSummary,
} from '@huddle/shared';
import { api, getToken, loadToken, setToken } from './api';
import { apiUrl } from './config';
import { kv, KEYS } from './storage';
import { unregisterPushToken } from './notifications';
import { setFocusedChannel } from './notify';
import { publish } from './bus';
import { deviceLabel } from './auth';

type HSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

interface MessageList {
  items: Message[];
  hasMore: boolean;
  loaded: boolean;
}
interface Thread {
  parent: Message | null;
  replies: Message[];
  loaded: boolean;
}

export interface State {
  ready: boolean;
  user: User | null;
  workspaces: WorkspaceSummary[];
  workspace: WorkspaceSummary | null;
  me: Member | null;
  members: Record<string, Member>;
  channels: Channel[];
  messages: Record<string, MessageList>;
  threads: Record<string, Thread>;
  online: Record<string, boolean>;
  /** key `${channelId}|${parentId ?? ''}` → userId → expiry (ms) */
  typing: Record<string, Record<string, number>>;
  connected: boolean;
}

const initial: State = {
  ready: false,
  user: null,
  workspaces: [],
  workspace: null,
  me: null,
  members: {},
  channels: [],
  messages: {},
  threads: {},
  online: {},
  typing: {},
  connected: false,
};

type Action =
  | { type: 'ready' }
  | { type: 'user'; user: User | null }
  | { type: 'workspaces'; workspaces: WorkspaceSummary[] }
  | { type: 'workspace'; workspace: WorkspaceSummary | null; me: Member | null }
  | { type: 'workspace/patch'; workspace: Partial<WorkspaceSummary> }
  | { type: 'members'; members: Member[] }
  | { type: 'member'; member: Member }
  | { type: 'channels'; channels: Channel[] }
  | { type: 'channel'; channel: Channel }
  | { type: 'channel/remove'; id: string }
  | { type: 'channel/read'; id: string; lastReadAt: string }
  | { type: 'channel/bump'; id: string; unread: boolean; mention: boolean }
  | { type: 'messages'; channelId: string; items: Message[]; hasMore: boolean; older: boolean }
  | { type: 'message'; message: Message }
  | { type: 'message/patch'; id: string; patch: Partial<Message> }
  | { type: 'message/remove'; channelId: string; messageId: string; parentId: string | null }
  | { type: 'reactions'; messageId: string; reactions: Reaction[] }
  | { type: 'thread'; parentId: string; parent: Message; replies: Message[] }
  | { type: 'online'; ids: string[] }
  | { type: 'presence'; userId: string; online: boolean }
  | { type: 'typing'; key: string; userId: string; until: number }
  | { type: 'typing/prune'; now: number }
  | { type: 'connected'; value: boolean };

function byTime(a: Message, b: Message) {
  return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
}

/** Insert or replace a message, keeping local-only fields the broadcast omits. */
function upsert(list: Message[], m: Message): Message[] {
  // polish: the server copy of an optimistic send replaces its pending copy.
  if (m.clientMsgId && !m.pending) list = list.filter((x) => x.id !== `${PENDING_ID_PREFIX}${m.clientMsgId}`);
  const i = list.findIndex((x) => x.id === m.id);
  if (i === -1) return [...list, m].sort(byTime);
  const copy = list.slice();
  copy[i] = mergeMessage(list[i], m);
  return copy;
}

function mapMessages(s: State, fn: (m: Message) => Message): Pick<State, 'messages' | 'threads'> {
  const messages: State['messages'] = {};
  for (const [k, v] of Object.entries(s.messages)) messages[k] = { ...v, items: v.items.map(fn) };
  const threads: State['threads'] = {};
  for (const [k, v] of Object.entries(s.threads))
    threads[k] = { ...v, parent: v.parent ? fn(v.parent) : null, replies: v.replies.map(fn) };
  return { messages, threads };
}

function reducer(s: State, a: Action): State {
  switch (a.type) {
    case 'ready':
      return { ...s, ready: true };
    case 'user':
      return a.user ? { ...s, user: a.user } : { ...initial, ready: true };
    case 'workspaces':
      return { ...s, workspaces: a.workspaces };
    case 'workspace':
      return {
        ...s,
        workspace: a.workspace,
        me: a.me,
        members: a.me ? { [a.me.userId]: a.me } : {},
        channels: [],
        messages: {},
        threads: {},
        online: {},
        typing: {},
      };
    case 'workspace/patch':
      return s.workspace ? { ...s, workspace: { ...s.workspace, ...a.workspace } } : s;
    case 'members':
      return { ...s, members: Object.fromEntries(a.members.map((m) => [m.userId, m])) };
    case 'member': {
      const me = s.me && a.member.userId === s.me.userId ? { ...s.me, ...a.member } : s.me;
      return { ...s, me, members: { ...s.members, [a.member.userId]: { ...s.members[a.member.userId], ...a.member } } };
    }
    case 'channels':
      return { ...s, channels: a.channels };
    case 'channel': {
      const i = s.channels.findIndex((c) => c.id === a.channel.id);
      if (a.channel.isArchived) return { ...s, channels: s.channels.filter((c) => c.id !== a.channel.id) };
      if (i === -1) return { ...s, channels: [...s.channels, a.channel] };
      const channels = s.channels.slice();
      channels[i] = { ...channels[i], ...a.channel };
      return { ...s, channels };
    }
    case 'channel/remove':
      return { ...s, channels: s.channels.filter((c) => c.id !== a.id) };
    case 'channel/read':
      return {
        ...s,
        channels: s.channels.map((c) => (c.id === a.id ? { ...c, unreadCount: 0, mentionCount: 0, lastReadAt: a.lastReadAt } : c)),
      };
    case 'channel/bump':
      return {
        ...s,
        channels: s.channels.map((c) =>
          c.id === a.id
            ? { ...c, unreadCount: (c.unreadCount ?? 0) + (a.unread ? 1 : 0), mentionCount: (c.mentionCount ?? 0) + (a.mention ? 1 : 0) }
            : c,
        ),
      };
    case 'messages': {
      const prev = s.messages[a.channelId];
      const fresh = a.older && prev ? [...a.items, ...prev.items.filter((m) => !a.items.some((x) => x.id === m.id))] : a.items;
      // polish: a reload keeps unsent (pending / failed) messages that the server doesn't have yet.
      const unsent = !a.older && prev ? prev.items.filter((m) => m.pending && !a.items.some((x) => x.clientMsgId === m.clientMsgId)) : [];
      const items = unsent.length ? [...fresh, ...unsent] : fresh;
      return { ...s, messages: { ...s.messages, [a.channelId]: { items, hasMore: a.hasMore, loaded: true } } };
    }
    case 'message': {
      const m = a.message;
      const next = { ...s };
      if (m.parentId) {
        const t = s.threads[m.parentId];
        if (t) next.threads = { ...s.threads, [m.parentId]: { ...t, replies: upsert(t.replies, m) } };
        // A reply "also sent to the channel" shows in the channel timeline too.
        if (!m.alsoInChannel) return t ? next : s;
      }
      const list = s.messages[m.channelId];
      if (list) next.messages = { ...s.messages, [m.channelId]: { ...list, items: upsert(list.items, m) } };
      const t = s.threads[m.id];
      if (t) next.threads = { ...next.threads, [m.id]: { ...t, parent: t.parent ? mergeMessage(t.parent, m) : m } };
      return next;
    }
    case 'message/patch':
      return { ...s, ...mapMessages(s, (m) => (m.id === a.id ? { ...m, ...a.patch } : m)) };
    case 'message/remove': {
      const next = { ...s };
      const list = s.messages[a.channelId];
      if (list) next.messages = { ...s.messages, [a.channelId]: { ...list, items: list.items.filter((m) => m.id !== a.messageId) } };
      if (a.parentId && s.threads[a.parentId]) {
        const t = s.threads[a.parentId];
        next.threads = { ...s.threads, [a.parentId]: { ...t, replies: t.replies.filter((m) => m.id !== a.messageId) } };
      }
      if (s.threads[a.messageId]) {
        const threads = { ...next.threads };
        delete threads[a.messageId];
        next.threads = threads;
      }
      return next;
    }
    case 'reactions':
      return { ...s, ...mapMessages(s, (m) => (m.id === a.messageId ? { ...m, reactions: a.reactions } : m)) };
    case 'thread':
    {
      const unsent = (s.threads[a.parentId]?.replies ?? []).filter((m) => m.pending && !a.replies.some((x) => x.clientMsgId === m.clientMsgId)); // polish
      return { ...s, threads: { ...s.threads, [a.parentId]: { parent: a.parent, replies: unsent.length ? [...a.replies, ...unsent] : a.replies, loaded: true } } };
    }
    case 'online':
      return { ...s, online: Object.fromEntries(a.ids.map((id) => [id, true])) };
    case 'presence': {
      const online = { ...s.online };
      if (a.online) online[a.userId] = true;
      else delete online[a.userId];
      return { ...s, online };
    }
    case 'typing':
      return { ...s, typing: { ...s.typing, [a.key]: { ...s.typing[a.key], [a.userId]: a.until } } };
    case 'typing/prune': {
      let changed = false;
      const typing: State['typing'] = {};
      for (const [k, v] of Object.entries(s.typing)) {
        const kept = Object.fromEntries(Object.entries(v).filter(([, until]) => until > a.now));
        if (Object.keys(kept).length !== Object.keys(v).length) changed = true;
        if (Object.keys(kept).length) typing[k] = kept;
      }
      return changed ? { ...s, typing } : s;
    }
    case 'connected':
      return { ...s, connected: a.value };
  }
}

export const typingKey = (channelId: string, parentId?: string | null) => `${channelId}|${parentId ?? ''}`;

function useStoreValue() {
  const [state, dispatch] = useReducer(reducer, initial);
  const ref = useRef(state);
  ref.current = state;
  const socketRef = useRef<HSocket | null>(null);
  /** Selected workspace id, updated synchronously (ref.current only catches up on the next render). */
  const wsId = useRef<string | null>(null);
  const activeChannel = useRef<string | null>(null);
  const activeThread = useRef<string | null>(null);
  const readTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTyping = useRef(0);

  // ---------- data loading
  const refreshChannels = useCallback(async () => {
    const wid = wsId.current;
    if (!wid) return;
    const { channels } = await api.listChannels(wid);
    if (wsId.current === wid) dispatch({ type: 'channels', channels });
  }, []);

  const refreshMembers = useCallback(async () => {
    const wid = wsId.current;
    if (!wid) return;
    const { members } = await api.listMembers(wid);
    if (wsId.current === wid) {
      dispatch({ type: 'members', members });
      dispatch({ type: 'online', ids: members.filter((m) => m.online).map((m) => m.userId) });
    }
  }, []);

  const refreshWorkspaces = useCallback(async () => {
    const { workspaces } = await api.listWorkspaces();
    dispatch({ type: 'workspaces', workspaces });
    return workspaces;
  }, []);

  const subscribe = useCallback(() => {
    const wid = wsId.current;
    const sock = socketRef.current;
    if (!wid || !sock?.connected) return;
    sock.emit('workspace.subscribe', { workspaceId: wid }, (r) => {
      if (r.ok && r.online && wsId.current === wid) dispatch({ type: 'online', ids: r.online });
    });
  }, []);

  const selectWorkspace = useCallback(
    async (id: string | null) => {
      if (!id) {
        wsId.current = null;
        dispatch({ type: 'workspace', workspace: null, me: null });
        await kv.set(KEYS.workspace, null);
        return;
      }
      const { workspace, member } = await api.getWorkspace(id);
      wsId.current = id;
      dispatch({ type: 'workspace', workspace, me: member });
      await kv.set(KEYS.workspace, id);
      await Promise.all([refreshChannels(), refreshMembers()]);
      subscribe();
    },
    [refreshChannels, refreshMembers, subscribe],
  );

  const reloadWorkspace = useCallback(async () => {
    const wid = wsId.current;
    if (!wid) return;
    const { workspace, member } = await api.getWorkspace(wid);
    if (wsId.current !== wid) return;
    dispatch({ type: 'workspace/patch', workspace });
    dispatch({ type: 'member', member });
  }, []);

  const afterAuth = useCallback(
    async (user: User) => {
      dispatch({ type: 'user', user });
      const list = await refreshWorkspaces();
      const saved = await kv.get(KEYS.workspace);
      const pick = list.find((w) => w.id === saved) ?? list[0];
      if (pick) await selectWorkspace(pick.id).catch(() => selectWorkspace(null));
    },
    [refreshWorkspaces, selectWorkspace],
  );

  // ---------- bootstrap
  useEffect(() => {
    (async () => {
      try {
        if (await loadToken()) {
          const { user } = await api.me();
          await afterAuth(user);
        }
      } catch {
        await setToken(null);
      } finally {
        dispatch({ type: 'ready' });
      }
    })();
  }, [afterAuth]);

  /** Resolves to a pending 2FA token when the account needs a code (finish with acceptToken). */
  const signIn = useCallback(
    async (email: string, password: string): Promise<{ pendingToken: string } | void> => {
      const r = await api.signIn({ email, password, device: deviceLabel() });
      if (r.twoFactorRequired) return { pendingToken: r.pendingToken };
      await setToken(r.token);
      await afterAuth(r.user);
    },
    [afterAuth],
  );
  /** Use a session token from the 2FA step or Google sign-in. */
  const acceptToken = useCallback(
    async (token: string) => {
      if (getToken()) await api.signOut().catch(() => {});
      await setToken(token);
      const { user } = await api.me();
      await afterAuth(user);
    },
    [afterAuth],
  );
  const signUp = useCallback(
    async (email: string, password: string, displayName: string, inviteToken?: string) => {
      // polish: signing up from an invite link lets invite-only servers accept the account.
      const body = { email, password, displayName, device: deviceLabel(), ...(inviteToken ? { inviteToken } : {}) };
      const r = await api.register(body);
      await setToken(r.token);
      await afterAuth(r.user);
    },
    [afterAuth],
  );
  const signOut = useCallback(async () => {
    await unregisterPushToken(); // needs the session, so before revoking it
    await api.signOut().catch(() => {}); // revoke this device's session
    socketRef.current?.disconnect();
    wsId.current = null;
    await setToken(null);
    await kv.set(KEYS.workspace, null);
    dispatch({ type: 'user', user: null });
  }, []);

  // ---------- messages
  const loadMessages = useCallback(async (channelId: string, older = false) => {
    const wid = wsId.current;
    if (!wid) return;
    const existing = ref.current.messages[channelId];
    const before = older ? existing?.items[0]?.id : undefined;
    if (older && (!existing?.hasMore || !before)) return;
    const r = await api.listMessages(wid, channelId, { before, limit: 40 });
    dispatch({ type: 'messages', channelId, items: r.messages, hasMore: r.hasMore, older });
  }, []);

  const loadThread = useCallback(async (messageId: string) => {
    const wid = wsId.current;
    if (!wid) return;
    const r = await api.getThread(wid, messageId);
    dispatch({ type: 'thread', parentId: r.parent.id, parent: r.parent, replies: r.replies });
  }, []);

  const markRead = useCallback((channelId: string) => {
    const wid = wsId.current;
    if (!wid) return;
    if (readTimer.current) clearTimeout(readTimer.current);
    readTimer.current = setTimeout(() => {
      api
        .markRead(wid, channelId)
        .then((r) => dispatch({ type: 'channel/read', id: channelId, lastReadAt: r.lastReadAt }))
        .catch(() => {});
    }, 400);
  }, []);

  const setActiveChannel = useCallback(
    (id: string | null) => {
      activeChannel.current = id;
      setFocusedChannel(id);
      if (id) markRead(id);
    },
    [markRead],
  );

  /** The open thread (reloaded after reconnects). */
  const setActiveThread = useCallback((id: string | null) => {
    activeThread.current = id;
  }, []);
  const getSocket = useCallback(() => socketRef.current, []);

  const sendTyping = useCallback((channelId: string, parentId?: string | null) => {
    const wid = wsId.current;
    const now = Date.now();
    if (!wid || now - lastTyping.current < 2500) return;
    lastTyping.current = now;
    socketRef.current?.emit('typing', { workspaceId: wid, channelId, parentId: parentId ?? null });
  }, []);

  // ---------- realtime
  useEffect(() => {
    if (!state.user) return;
    let sock: HSocket | null = null;
    {
      sock = io(apiUrl(), { auth: { token: getToken() ?? '' }, transports: ['websocket'] });
      socketRef.current = sock;
      const inWs = (wid: string) => wsId.current === wid;

      sock.on('connect', () => {
        dispatch({ type: 'connected', value: true });
        subscribe();
        // Catch up on anything missed while disconnected.
        refreshChannels().catch(() => {});
        const open = activeChannel.current;
        if (open) loadMessages(open).catch(() => {});
        if (activeThread.current) loadThread(activeThread.current).catch(() => {});
      });
      sock.on('disconnect', () => dispatch({ type: 'connected', value: false }));
      // Let feature modules (src/commands.tsx, src/people.tsx, …) hear every event too (see src/bus.ts).
      sock.onAny((event: string, payload: unknown) => publish(event, payload));

      sock.on('message.created', ({ message: m }) => {
        if (!inWs(m.workspaceId)) return;
        dispatch({ type: 'message', message: m });
        const s = ref.current;
        const me = s.user?.id;
        if (m.userId === me) return;
        const channel = s.channels.find((c) => c.id === m.channelId);
        if (!channel) {
          // e.g. someone started a DM with us — pull the sidebar.
          refreshChannels().catch(() => {});
          return;
        }
        const isDm = channel.kind === 'dm' || channel.kind === 'group_dm';
        const mention = isDm || (!!me && m.mentions.includes(me)) || hasBroadcast(m.body);
        if (activeChannel.current === m.channelId) {
          markRead(m.channelId);
        } else {
          dispatch({ type: 'channel/bump', id: m.channelId, unread: inChannelTimeline(m), mention });
        }
        // Banners/pushes come from the server's `notification` event (src/notify.tsx).
      });
      sock.on('message.updated', ({ message }) => inWs(message.workspaceId) && dispatch({ type: 'message', message }));
      sock.on('message.deleted', (p) => inWs(p.workspaceId) && dispatch({ type: 'message/remove', ...p }));
      sock.on('reaction.updated', (p) => inWs(p.workspaceId) && dispatch({ type: 'reactions', messageId: p.messageId, reactions: p.reactions }));
      sock.on('channel.upserted', async ({ channel }) => {
        if (!inWs(channel.workspaceId)) return;
        if (ref.current.channels.some((c) => c.id === channel.id)) {
          dispatch({ type: 'channel', channel });
          return;
        }
        // Unknown channel: only show it if we're actually a member.
        try {
          const r = await api.getChannel(channel.workspaceId, channel.id);
          if (r.channel.isMember && !r.channel.isArchived) dispatch({ type: 'channel', channel: r.channel });
        } catch {}
      });
      sock.on('channel.removed', (p) => inWs(p.workspaceId) && dispatch({ type: 'channel/remove', id: p.channelId }));
      sock.on('channel.read', (p) => inWs(p.workspaceId) && dispatch({ type: 'channel/read', id: p.channelId, lastReadAt: p.lastReadAt }));
      // ---- threads: per-viewer quotes, and "mark unread" from another device
      sock.on('message.refs', (p) => inWs(p.workspaceId) && dispatch({ type: 'message/patch', id: p.messageId, patch: { shared: p.shared, unfurls: p.unfurls } }));
      sock.on('channel.unread', (p) => {
        const c = ref.current.channels.find((x) => x.id === p.channelId);
        if (inWs(p.workspaceId) && c) dispatch({ type: 'channel', channel: { ...c, unreadCount: p.unreadCount, mentionCount: p.mentionCount, lastReadAt: p.lastReadAt } });
      });
      sock.on('member.updated', ({ member }) => {
        if (!inWs(member.workspaceId)) return;
        dispatch({ type: 'member', member });
        if (member.userId === ref.current.user?.id && member.deactivated) {
          refreshWorkspaces().then((l) => selectWorkspace(l[0]?.id ?? null)).catch(() => {});
        } else if (member.userId === ref.current.user?.id) {
          reloadWorkspace().catch(() => {});
        }
      });
      sock.on('workspace.updated', (p) => inWs(p.workspaceId) && reloadWorkspace().catch(() => {}));
      // platform: a suspended workspace is closed right away (the workspace list shows why).
      sock.on('workspace.suspended', (p) => {
        if (!inWs(p.workspaceId)) return;
        selectWorkspace(null).catch(() => {});
        refreshWorkspaces().catch(() => {});
      });
      // harden: an admin signed this person out of the workspace (only this one): back to the list.
      sock.on('workspace.access_changed', (p) => {
        if (!inWs(p.workspaceId)) return;
        selectWorkspace(null).catch(() => {});
        refreshWorkspaces().catch(() => {});
      });
      sock.on('typing', (p) => {
        if (!inWs(p.workspaceId) || p.userId === ref.current.user?.id) return;
        dispatch({ type: 'typing', key: typingKey(p.channelId, p.parentId), userId: p.userId, until: Date.now() + 4000 });
      });
      sock.on('presence', (p) => inWs(p.workspaceId) && dispatch({ type: 'presence', userId: p.userId, online: p.online }));
    }

    const prune = setInterval(() => dispatch({ type: 'typing/prune', now: Date.now() }), 1500);
    const appState = AppState.addEventListener('change', (st) => {
      if (st !== 'active') return;
      if (sock && !sock.connected) sock.connect();
      refreshChannels().catch(() => {});
      if (activeChannel.current) markRead(activeChannel.current);
    });
    return () => {
      clearInterval(prune);
      appState.remove();
      sock?.removeAllListeners();
      sock?.disconnect();
      socketRef.current = null;
    };
  }, [state.user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-subscribe whenever the selected workspace changes.
  useEffect(() => {
    subscribe();
  }, [state.workspace?.id, subscribe]);

  const actions = useMemo(
    () => ({
      dispatch,
      signIn,
      acceptToken,
      signUp,
      signOut,
      refreshWorkspaces,
      selectWorkspace,
      reloadWorkspace,
      refreshChannels,
      refreshMembers,
      loadMessages,
      loadThread,
      markRead,
      setActiveChannel,
      sendTyping,
      setActiveThread,
      getSocket,
    }),
    [signIn, acceptToken, signUp, signOut, refreshWorkspaces, selectWorkspace, reloadWorkspace, refreshChannels, refreshMembers, loadMessages, loadThread, markRead, setActiveChannel, sendTyping, setActiveThread, getSocket],
  );
  return { state, actions };
}

type StoreValue = ReturnType<typeof useStoreValue>;
const Ctx = createContext<StoreValue | null>(null);

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const value = useStoreValue();
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useStore outside StoreProvider');
  return v;
}

/** Convenience: current workspace + my role (screens under the tab bar always have one). */
export function useWorkspace() {
  const { state } = useStore();
  const ws = state.workspace!;
  return { ws, wid: ws?.id, role: ws?.role ?? 'member', settings: ws?.settings, me: state.user! };
}

export function channelLabel(c: Channel, members: Record<string, Member>, meId?: string): string {
  if (c.kind === 'dm' || c.kind === 'group_dm') {
    const others = (c.memberIds ?? []).filter((id) => id !== meId);
    if (others.length === 0) return `${members[meId ?? '']?.displayName ?? 'You'} (you)`;
    return others.map((id) => members[id]?.displayName ?? 'Unknown').join(', ');
  }
  return c.name;
}
