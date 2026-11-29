import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { DEFAULT_SIDEBAR, detectTimeZone, type SidebarPrefs, type SidebarState, type UserGroup } from '@huddle/shared';
import { api } from '../lib/api';
import { useAuth } from './auth';
import { useSocket, useSocketEvent } from './socket';
import { useWorkspace } from './workspace';
import { ProfilePanel } from '../components/FullProfile';

/**
 * Workspace-scoped "people" state: user groups, the synced sidebar layout,
 * and a profile card that any component can open with `openProfile(userId)`.
 */
interface PeopleState {
  groups: UserGroup[];
  groupMap: Map<string, UserGroup>;
  refreshGroups: () => Promise<void>;
  sidebar: SidebarState;
  /** Apply a change locally right away, then persist it (and resync on failure). */
  updateSidebar: (local: (s: SidebarState) => SidebarState, persist: () => Promise<unknown>) => Promise<void>;
  setPrefs: (p: Partial<SidebarPrefs>) => Promise<void>;
  refreshSidebar: () => Promise<void>;
  openProfile: (userId: string) => void;
}

const Ctx = createContext<PeopleState | null>(null);

export function usePeople() {
  const c = useContext(Ctx);
  if (!c) throw new Error('usePeople outside PeopleProvider');
  return c;
}

export function PeopleProvider({ children }: { children: ReactNode }) {
  const { wid, refreshChannels, channels } = useWorkspace();
  const { user, setUser } = useAuth();
  const { connected } = useSocket();
  const [groups, setGroups] = useState<UserGroup[]>([]);
  const [sidebar, setSidebar] = useState<SidebarState>(DEFAULT_SIDEBAR);
  const [profileId, setProfileId] = useState<string | null>(null);

  const refreshGroups = useCallback(async () => {
    const r = await api.listGroups(wid);
    setGroups(r.groups);
  }, [wid]);
  const refreshSidebar = useCallback(async () => {
    const r = await api.getSidebar(wid);
    setSidebar(r.sidebar);
  }, [wid]);

  useEffect(() => {
    refreshGroups().catch(() => {});
    refreshSidebar().catch(() => {});
  }, [refreshGroups, refreshSidebar, connected]);

  // First visit on a device: default the profile's time zone to the browser's.
  useEffect(() => {
    if (!user || user.timezone) return;
    const tz = detectTimeZone();
    if (tz) api.updateProfile({ timezone: tz }).then((r) => setUser(r.user)).catch(() => {});
  }, [user, setUser]);

  useSocketEvent('group.upserted', ({ group }) => {
    if (group.workspaceId !== wid) return;
    setGroups((l) => [...l.filter((g) => g.id !== group.id), group].sort((a, b) => a.handle.localeCompare(b.handle)));
    // Being added to a group can put us in its default channels.
    if (user && group.memberIds.includes(user.id) && group.defaultChannelIds.some((id) => !channels.some((c) => c.id === id)))
      refreshChannels().catch(() => {});
  });
  useSocketEvent('group.removed', ({ workspaceId, groupId }) => {
    if (workspaceId === wid) setGroups((l) => l.filter((g) => g.id !== groupId));
  });
  useSocketEvent('sidebar.updated', ({ workspaceId }) => {
    if (workspaceId === wid) refreshSidebar().catch(() => {});
  });
  useSocketEvent('message.created', ({ message }) => {
    if (message.workspaceId !== wid || message.parentId) return;
    setSidebar((s) => ({ ...s, lastActivity: { ...s.lastActivity, [message.channelId]: message.createdAt } }));
  });

  const updateSidebar = useCallback(
    async (local: (s: SidebarState) => SidebarState, persist: () => Promise<unknown>) => {
      setSidebar(local);
      try {
        await persist();
      } catch (e) {
        await refreshSidebar().catch(() => {});
        throw e;
      }
    },
    [refreshSidebar],
  );
  const setPrefs = useCallback(
    (p: Partial<SidebarPrefs>) => updateSidebar((s) => ({ ...s, ...p }), () => api.setSidebarPrefs(wid, p)),
    [updateSidebar, wid],
  );

  const groupMap = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const value: PeopleState = {
    groups,
    groupMap,
    refreshGroups,
    sidebar,
    updateSidebar,
    setPrefs,
    refreshSidebar,
    openProfile: setProfileId,
  };
  return (
    <Ctx.Provider value={value}>
      {children}
      {profileId && <ProfilePanel userId={profileId} onClose={() => setProfileId(null)} />}
    </Ctx.Provider>
  );
}
