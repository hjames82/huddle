import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { GifCapability, MemberProfile, ProfileField } from '@huddle/shared';
import { api } from '../lib/api';
import { useAuth } from './auth';
import { useSocket, useSocketEvent } from './socket';
import { lazyPage } from '../lib/lazyPage';

// polish: the profile editor loads when first opened.
const ProfileEditor = lazyPage<{ userId: string; section?: string; onClose: () => void }>(() => import('../components/ProfileEditor'), 'ProfileEditor');

/**
 * giphy feature state for the open workspace: whether GIFs are available, the viewer's autoplay
 * preference, and everyone's extended profiles + the workspace's custom profile fields.
 */
interface GiphyState {
  gifs: GifCapability;
  autoplay: boolean;
  setAutoplay: (v: boolean) => Promise<void>;
  /** userId → extended profile (as this viewer may see it). */
  profiles: Map<string, MemberProfile>;
  fields: ProfileField[];
  refreshProfiles: () => Promise<void>;
  refreshFields: () => Promise<void>;
  /** Apply a profile we just got from the server. */
  putProfile: (p: MemberProfile) => void;
  /** Open the profile editor for yourself (or, for admins, someone else), optionally at a section. */
  openEditor: (userId: string, section?: string) => void;
}

const OFF: GifCapability = { available: false, configured: false, enabled: false, rating: 'pg' };
const Ctx = createContext<GiphyState | null>(null);

export function useGiphy() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useGiphy outside GiphyProvider');
  return c;
}
/** For components that may render outside a workspace (e.g. previews). */
export const useOptionalGiphy = () => useContext(Ctx);

export function GiphyProvider({ wid, children }: { wid: string; children: ReactNode }) {
  const { user, setUser } = useAuth();
  const { connected } = useSocket();
  const [gifs, setGifs] = useState<GifCapability>(OFF);
  const [profiles, setProfiles] = useState<Map<string, MemberProfile>>(new Map());
  const [fields, setFields] = useState<ProfileField[]>([]);
  const [editing, setEditing] = useState<{ userId: string; section?: string } | null>(null);

  const refreshGifs = useCallback(() => api.gifConfig(wid).then((r) => setGifs(r.capability)).catch(() => setGifs(OFF)), [wid]);
  const refreshProfiles = useCallback(async () => {
    const r = await api.listProfiles(wid);
    setProfiles(new Map(r.profiles.map((p) => [p.userId, p])));
  }, [wid]);
  const refreshFields = useCallback(async () => setFields((await api.listProfileFields(wid)).fields), [wid]);

  useEffect(() => {
    refreshGifs();
    refreshProfiles().catch(() => {});
    refreshFields().catch(() => {});
  }, [refreshGifs, refreshProfiles, refreshFields, connected]);

  useSocketEvent('workspace.updated', ({ workspaceId }) => workspaceId === wid && refreshGifs());
  useSocketEvent('profileFields.updated', ({ workspaceId }) => {
    if (workspaceId !== wid) return;
    refreshFields().catch(() => {});
    refreshProfiles().catch(() => {});
  });
  useSocketEvent('profile.updated', ({ workspaceId, userIds }) => {
    if (workspaceId !== wid) return;
    // Values differ per viewer (admins-only fields), so refetch rather than trusting a broadcast.
    Promise.all(userIds.map((u) => api.getProfile(wid, u).then((r) => r.profile).catch(() => null))).then((ps) =>
      setProfiles((m) => {
        const n = new Map(m);
        for (const p of ps) if (p) n.set(p.userId, { ...n.get(p.userId), ...p });
        return n;
      }),
    );
  });
  useSocketEvent('member.updated', ({ member }) => {
    if (member.workspaceId === wid && !profiles.has(member.userId)) refreshProfiles().catch(() => {});
  });

  const putProfile = useCallback((p: MemberProfile) => setProfiles((m) => new Map(m).set(p.userId, p)), []);
  const autoplay = user?.autoplayGifs !== false;
  const setAutoplay = useCallback(
    async (v: boolean) => {
      const r = await api.setGifPrefs({ autoplayGifs: v });
      setUser(r.user);
    },
    [setUser],
  );

  const openEditor = useCallback((userId: string, section?: string) => setEditing({ userId, section }), []);
  const value = useMemo(
    () => ({ gifs, autoplay, setAutoplay, profiles, fields, refreshProfiles, refreshFields, putProfile, openEditor }),
    [gifs, autoplay, setAutoplay, profiles, fields, refreshProfiles, refreshFields, putProfile, openEditor],
  );
  return (
    <Ctx.Provider value={value}>
      {children}
      {editing && <ProfileEditor key={editing.userId} userId={editing.userId} section={editing.section} onClose={() => setEditing(null)} />}
    </Ctx.Provider>
  );
}

/** Tracks `prefers-reduced-motion`. */
export function useReducedMotion() {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const q = window.matchMedia?.(query);
    if (!q) return;
    const f = () => setReduced(q.matches);
    q.addEventListener('change', f);
    return () => q.removeEventListener('change', f);
  }, []);
  return reduced;
}
