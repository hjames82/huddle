import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_SIDEBAR,
  detectTimeZone,
  type Message,
  type ServerToClientEvents,
  type SidebarItemPref,
  type SidebarPrefs,
  type SidebarState,
  type UserGroup,
} from '@huddle/shared';
import { api } from './api';
import { useStore } from './store';
import { setGroupRegistry } from './groupRegistry';
import { subscribe } from './bus';

/**
 * Workspace "people" state for the mobile app: user groups and the synced sidebar
 * layout (sections, stars, sort, unreads-only). Lives beside the main store.
 */
function usePeopleValue() {
  const { state, actions } = useStore();
  const wid = state.workspace?.id ?? null;
  const user = state.user;
  const [groups, setGroups] = useState<UserGroup[]>([]);
  const [sidebar, setSidebar] = useState<SidebarState>(DEFAULT_SIDEBAR);

  const refreshGroups = useCallback(async () => {
    if (!wid) return;
    const r = await api.listGroups(wid);
    setGroups(r.groups);
  }, [wid]);
  const refreshSidebar = useCallback(async () => {
    if (!wid) return;
    const r = await api.getSidebar(wid);
    setSidebar(r.sidebar);
  }, [wid]);

  useEffect(() => {
    setGroups([]);
    setSidebar(DEFAULT_SIDEBAR);
    refreshGroups().catch(() => {});
    refreshSidebar().catch(() => {});
  }, [refreshGroups, refreshSidebar, state.connected]);

  useEffect(() => setGroupRegistry(groups), [groups]);

  // Default the profile's time zone to the device's on first use.
  useEffect(() => {
    if (!user || user.timezone) return;
    const tz = detectTimeZone();
    if (tz) api.updateProfile({ timezone: tz }).then((r) => actions.dispatch({ type: 'user', user: r.user })).catch(() => {});
  }, [user, actions]);

  useEffect(() => {
    const offs = [
      subscribe('group.upserted', ({ group: g }: Parameters<ServerToClientEvents['group.upserted']>[0]) => {
        if (g.workspaceId !== wid) return;
        setGroups((l) => [...l.filter((x) => x.id !== g.id), g].sort((a, b) => a.handle.localeCompare(b.handle)));
      }),
      subscribe('group.removed', (p: Parameters<ServerToClientEvents['group.removed']>[0]) => {
        if (p.workspaceId === wid) setGroups((l) => l.filter((x) => x.id !== p.groupId));
      }),
      subscribe('sidebar.updated', (p: Parameters<ServerToClientEvents['sidebar.updated']>[0]) => {
        if (p.workspaceId === wid) refreshSidebar().catch(() => {});
      }),
      subscribe('message.created', ({ message: m }: { message: Message }) => {
        if (m.workspaceId === wid && !m.parentId) setSidebar((s) => ({ ...s, lastActivity: { ...s.lastActivity, [m.channelId]: m.createdAt } }));
      }),
    ];
    return () => offs.forEach((f) => f());
  }, [wid, refreshSidebar]);

  const update = useCallback(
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

  const setPrefs = useCallback((p: Partial<SidebarPrefs>) => update((s) => ({ ...s, ...p }), () => api.setSidebarPrefs(wid!, p)), [update, wid]);

  const setItem = useCallback(
    (channelId: string, patch: Partial<Omit<SidebarItemPref, 'channelId'>>) =>
      update(
        (s) => {
          const cur = s.items.find((i) => i.channelId === channelId) ?? { channelId, sectionId: null, starred: false };
          return { ...s, items: [...s.items.filter((i) => i.channelId !== channelId), { ...cur, ...patch }] };
        },
        () => api.setSidebarChannel(wid!, channelId, patch),
      ),
    [update, wid],
  );

  const createSection = useCallback(
    async (name: string) => {
      const { section } = await api.createSidebarSection(wid!, name);
      setSidebar((s) => ({ ...s, sections: [...s.sections.filter((x) => x.id !== section.id), section] }));
      return section;
    },
    [wid],
  );
  const renameSection = useCallback(
    (id: string, name: string) =>
      update((s) => ({ ...s, sections: s.sections.map((x) => (x.id === id ? { ...x, name } : x)) }), () => api.updateSidebarSection(wid!, id, { name })),
    [update, wid],
  );
  const deleteSection = useCallback(
    (id: string) =>
      update(
        (s) => ({ ...s, sections: s.sections.filter((x) => x.id !== id), items: s.items.map((i) => (i.sectionId === id ? { ...i, sectionId: null } : i)) }),
        () => api.deleteSidebarSection(wid!, id),
      ),
    [update, wid],
  );
  const moveSection = useCallback(
    (id: string, delta: number) => {
      const ids = [...sidebar.sections].sort((a, b) => a.position - b.position).map((s) => s.id);
      const i = ids.indexOf(id);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= ids.length) return Promise.resolve();
      [ids[i], ids[j]] = [ids[j], ids[i]];
      return update((s) => ({ ...s, sections: s.sections.map((x) => ({ ...x, position: ids.indexOf(x.id) })) }), () => api.reorderSidebarSections(wid!, ids));
    },
    [update, wid, sidebar.sections],
  );
  const toggleCollapsed = useCallback(
    (key: string, kind: 'builtin' | 'custom', collapsed: boolean) =>
      kind === 'custom'
        ? update(
            (s) => ({ ...s, sections: s.sections.map((x) => (x.id === key ? { ...x, collapsed: !collapsed } : x)) }),
            () => api.updateSidebarSection(wid!, key, { collapsed: !collapsed }),
          )
        : setPrefs({ collapsed: collapsed ? sidebar.collapsed.filter((k) => k !== key) : [...sidebar.collapsed, key] }),
    [update, setPrefs, wid, sidebar.collapsed],
  );

  const groupMap = useMemo(() => Object.fromEntries(groups.map((g) => [g.id, g])), [groups]);

  return {
    groups,
    groupMap,
    refreshGroups,
    sidebar,
    refreshSidebar,
    setPrefs,
    setItem,
    createSection,
    renameSection,
    deleteSection,
    moveSection,
    toggleCollapsed,
  };
}

type PeopleValue = ReturnType<typeof usePeopleValue>;
const Ctx = createContext<PeopleValue | null>(null);

export function PeopleProvider({ children }: { children: React.ReactNode }) {
  const value = usePeopleValue();
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePeople() {
  const v = useContext(Ctx);
  if (!v) throw new Error('usePeople outside PeopleProvider');
  return v;
}
