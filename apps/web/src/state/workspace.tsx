import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { inChannelTimeline, isDndActive, type Channel, type Member, type WorkspaceSummary } from '@huddle/shared';
import { api } from '../lib/api';
import { useAuth } from './auth';
import { useSocket, useSocketEvent } from './socket';

export interface WorkspaceState {
  wid: string;
  workspace: WorkspaceSummary;
  me: Member;
  members: Member[];
  memberMap: Map<string, Member>;
  channels: Channel[];
  online: Set<string>;
  /** channelId -> userIds currently typing (top-level composer only; threads keyed `${cid}:${parentId}`) */
  typing: Map<string, string[]>;
  activeChannelId: string | null;
  setActiveChannelId: (id: string | null) => void;
  refreshChannels: () => Promise<void>;
  refreshMembers: () => Promise<void>;
  refreshWorkspace: () => Promise<void>;
  upsertChannel: (c: Channel) => void;
  removeChannel: (id: string) => void;
  markRead: (cid: string) => void;
  /** Human label for a channel ("#general", or DM participant names). */
  channelLabel: (c: Channel) => string;
}

const Ctx = createContext<WorkspaceState | null>(null);

export function useWorkspace() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useWorkspace outside provider');
  return c;
}

export function WorkspaceProvider({
  wid,
  children,
  fallback,
  onLost,
}: {
  wid: string;
  children: ReactNode;
  fallback: ReactNode;
  onLost: () => void;
}) {
  const { user } = useAuth();
  const { socket, connected } = useSocket();
  const [workspace, setWorkspace] = useState<WorkspaceSummary | null>(null);
  const [me, setMe] = useState<Member | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [online, setOnline] = useState<Set<string>>(new Set());
  const [typing, setTyping] = useState<Map<string, string[]>>(new Map());
  const [activeChannelId, setActiveChannelId] = useState<string | null>(null);
  const activeRef = useRef<string | null>(null);
  activeRef.current = activeChannelId;
  const typingTimers = useRef(new Map<string, number>());

  const refreshWorkspace = useCallback(async () => {
    const r = await api.getWorkspace(wid);
    setWorkspace(r.workspace);
    setMe(r.member);
  }, [wid]);
  const refreshChannels = useCallback(async () => {
    const r = await api.listChannels(wid);
    setChannels(r.channels);
  }, [wid]);
  const refreshMembers = useCallback(async () => {
    const r = await api.listMembers(wid);
    setMembers(r.members);
    setOnline((prev) => {
      const s = new Set(prev);
      for (const m of r.members) if (m.online) s.add(m.userId);
      return s;
    });
  }, [wid]);

  useEffect(() => {
    setWorkspace(null);
    setChannels([]);
    setMembers([]);
    setOnline(new Set());
    Promise.all([refreshWorkspace(), refreshChannels(), refreshMembers()]).catch(onLost);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wid]);

  // Subscribe to the workspace's realtime feed (and again after reconnects).
  useEffect(() => {
    if (!socket || !connected) return;
    socket.emit('workspace.subscribe', { workspaceId: wid }, (r) => {
      if (r.ok && r.online) setOnline(new Set(r.online));
    });
    // After a reconnect we may have missed events; resync the sidebar.
    refreshChannels().catch(() => {});
  }, [socket, connected, wid, refreshChannels]);

  const upsertChannel = useCallback((c: Channel) => {
    setChannels((list) => {
      const i = list.findIndex((x) => x.id === c.id);
      if (i === -1) return [...list, c].sort((a, b) => a.name.localeCompare(b.name));
      const next = list.slice();
      next[i] = { ...list[i], ...c };
      return next.filter((x) => !x.isArchived);
    });
  }, []);
  const removeChannel = useCallback((id: string) => setChannels((l) => l.filter((c) => c.id !== id)), []);
  const markRead = useCallback(
    (cid: string) => {
      setChannels((l) => l.map((c) => (c.id === cid ? { ...c, unreadCount: 0, mentionCount: 0 } : c)));
      api.markRead(wid, cid).catch(() => {});
    },
    [wid],
  );

  const memberMap = useMemo(() => new Map(members.map((m) => [m.userId, m])), [members]);

  const channelLabel = useCallback(
    (c: Channel) => {
      if (c.kind === 'public' || c.kind === 'private') return c.name;
      const others = (c.memberIds ?? []).filter((id) => id !== user?.id);
      if (others.length === 0) return `${memberMap.get(user?.id ?? '')?.displayName ?? 'You'} (you)`;
      return others.map((id) => memberMap.get(id)?.displayName ?? 'Someone').join(', ');
    },
    [memberMap, user?.id],
  );

  // ---- realtime handlers
  useSocketEvent('message.created', ({ message }) => {
    if (message.workspaceId !== wid) return;
    const ch = channels.find((c) => c.id === message.channelId);
    if (!ch) {
      // e.g. someone opened a new DM with us
      refreshChannels().catch(() => {});
      return;
    }
    if (message.userId === user?.id) return;
    const mentionsMe =
      message.mentions.includes(user?.id ?? '') || /(^|\s)@(here|channel|everyone)\b/.test(message.body) || ch.kind === 'dm' || ch.kind === 'group_dm';
    const viewing = activeRef.current === ch.id && !document.hidden;
    if (inChannelTimeline(message) && !viewing) {
      setChannels((l) =>
        l.map((c) =>
          c.id === ch.id ? { ...c, unreadCount: (c.unreadCount ?? 0) + 1, mentionCount: (c.mentionCount ?? 0) + (mentionsMe ? 1 : 0) } : c,
        ),
      );
    }
    // Desktop notification when the tab is in the background.
    const wantsNotify = !ch.muted && ch.notify !== 'none' && (ch.notify === 'all' ? mentionsMe || ch.kind !== 'public' : mentionsMe);
    // Paused notifications (Do Not Disturb / outside the notification schedule) never pop up.
    if (document.hidden && wantsNotify && !isDndActive(me) && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const author = memberMap.get(message.userId)?.displayName ?? 'Someone';
      const text = message.body.replace(/<@([0-9a-f-]{36})>/g, (_, id) => `@${memberMap.get(id)?.displayName ?? 'someone'}`);
      try {
        new Notification(`${author} in ${ch.kind === 'public' || ch.kind === 'private' ? '#' + ch.name : 'a direct message'}`, {
          body: text.slice(0, 200),
          tag: message.id,
        });
      } catch {
        /* some browsers disallow constructor */
      }
    }
  });

  useSocketEvent('channel.upserted', ({ channel }) => {
    if (channel.workspaceId !== wid) return;
    const existing = channels.find((c) => c.id === channel.id);
    if (existing) {
      if (channel.isArchived) removeChannel(channel.id);
      else upsertChannel(channel);
    } else if (channel.kind !== 'public' || channel.createdBy === user?.id) {
      refreshChannels().catch(() => {});
    }
  });
  useSocketEvent('channel.removed', ({ workspaceId, channelId }) => {
    if (workspaceId === wid) removeChannel(channelId);
  });
  useSocketEvent('channel.read', ({ workspaceId, channelId, lastReadAt }) => {
    if (workspaceId !== wid) return;
    setChannels((l) => l.map((c) => (c.id === channelId ? { ...c, unreadCount: 0, mentionCount: 0, lastReadAt } : c)));
  });
  useSocketEvent('channel.unread', (p) => {
    if (p.workspaceId !== wid) return;
    setChannels((l) => l.map((c) => (c.id === p.channelId ? { ...c, unreadCount: p.unreadCount, mentionCount: p.mentionCount, lastReadAt: p.lastReadAt } : c)));
  });
  useSocketEvent('member.updated', ({ member }) => {
    if (member.workspaceId !== wid) return;
    setMembers((l) => {
      const i = l.findIndex((m) => m.userId === member.userId);
      if (i === -1) return [...l, member];
      const n = l.slice();
      n[i] = { ...l[i], ...member };
      return n;
    });
    if (member.userId === user?.id) {
      if (member.deactivated) onLost();
      else {
        setMe((m) => (m ? { ...m, ...member } : m));
        if (member.role !== workspace?.role) refreshWorkspace().catch(() => {});
      }
    }
  });
  useSocketEvent('workspace.updated', ({ workspaceId }) => {
    if (workspaceId === wid) refreshWorkspace().catch(() => {});
  });
  useSocketEvent('presence', ({ workspaceId, userId, online: on }) => {
    if (workspaceId !== wid) return;
    setOnline((prev) => {
      const s = new Set(prev);
      if (on) s.add(userId);
      else s.delete(userId);
      return s;
    });
  });
  useSocketEvent('typing', ({ workspaceId, channelId, userId, parentId }) => {
    if (workspaceId !== wid || userId === user?.id) return;
    const key = parentId ? `${channelId}:${parentId}` : channelId;
    const timerKey = `${key}|${userId}`;
    setTyping((prev) => {
      const n = new Map(prev);
      const list = n.get(key) ?? [];
      if (!list.includes(userId)) n.set(key, [...list, userId]);
      return n;
    });
    window.clearTimeout(typingTimers.current.get(timerKey));
    typingTimers.current.set(
      timerKey,
      window.setTimeout(() => {
        setTyping((prev) => {
          const n = new Map(prev);
          n.set(key, (n.get(key) ?? []).filter((u) => u !== userId));
          return n;
        });
      }, 4000),
    );
  });
  // A message from someone clears their typing indicator.
  useSocketEvent('message.created', ({ message }) => {
    const key = message.parentId ? `${message.channelId}:${message.parentId}` : message.channelId;
    setTyping((prev) => {
      if (!prev.get(key)?.includes(message.userId)) return prev;
      const n = new Map(prev);
      n.set(key, (n.get(key) ?? []).filter((u) => u !== message.userId));
      return n;
    });
  });

  if (!workspace || !me) return <>{fallback}</>;

  const value: WorkspaceState = {
    wid,
    workspace,
    me,
    members,
    memberMap,
    channels,
    online,
    typing,
    activeChannelId,
    setActiveChannelId,
    refreshChannels,
    refreshMembers,
    refreshWorkspace,
    upsertChannel,
    removeChannel,
    markRead,
    channelLabel,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
