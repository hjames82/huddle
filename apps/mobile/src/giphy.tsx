import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo } from 'react-native';
import type { GifCapability, MemberProfile, ProfileField } from '@huddle/shared';
import { api } from './api';
import { subscribe } from './bus';
import { useStore } from './store';

/**
 * giphy feature state for the selected workspace: whether GIFs are available, the autoplay
 * preference, and extended profiles + custom profile fields. Lives beside the main store.
 */
interface GiphyState {
  gifs: GifCapability;
  autoplay: boolean;
  setAutoplay: (v: boolean) => Promise<void>;
  profiles: Record<string, MemberProfile>;
  fields: ProfileField[];
  refreshProfiles: () => Promise<void>;
  refreshFields: () => Promise<void>;
  putProfile: (p: MemberProfile) => void;
}

const OFF: GifCapability = { available: false, configured: false, enabled: false, rating: 'pg' };
const Ctx = createContext<GiphyState | null>(null);

export function useGiphy() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useGiphy outside GiphyProvider');
  return c;
}
export const useOptionalGiphy = () => useContext(Ctx);

export function GiphyProvider({ children }: { children: React.ReactNode }) {
  const { state, actions } = useStore();
  const wid = state.workspace?.id ?? null;
  const [gifs, setGifs] = useState<GifCapability>(OFF);
  const [profiles, setProfiles] = useState<Record<string, MemberProfile>>({});
  const [fields, setFields] = useState<ProfileField[]>([]);

  const refreshGifs = useCallback(() => {
    if (!wid) return setGifs(OFF);
    api.gifConfig(wid).then((r) => setGifs(r.capability)).catch(() => setGifs(OFF));
  }, [wid]);
  const refreshProfiles = useCallback(async () => {
    if (!wid) return;
    const r = await api.listProfiles(wid);
    setProfiles(Object.fromEntries(r.profiles.map((p) => [p.userId, p])));
  }, [wid]);
  const refreshFields = useCallback(async () => {
    if (!wid) return;
    setFields((await api.listProfileFields(wid)).fields);
  }, [wid]);

  useEffect(() => {
    setProfiles({});
    setFields([]);
    refreshGifs();
    refreshProfiles().catch(() => {});
    refreshFields().catch(() => {});
  }, [refreshGifs, refreshProfiles, refreshFields, state.connected]);

  useEffect(() => {
    const offs = [
      subscribe('workspace.updated', (p: { workspaceId: string }) => p.workspaceId === wid && refreshGifs()),
      subscribe('profileFields.updated', (p: { workspaceId: string }) => {
        if (p.workspaceId !== wid) return;
        refreshFields().catch(() => {});
        refreshProfiles().catch(() => {});
      }),
      subscribe('profile.updated', (p: { workspaceId: string; userIds: string[] }) => {
        if (p.workspaceId !== wid || !wid) return;
        Promise.all(p.userIds.map((u) => api.getProfile(wid, u).then((r) => r.profile).catch(() => null))).then((list) =>
          setProfiles((m) => {
            const n = { ...m };
            for (const x of list) if (x) n[x.userId] = x;
            return n;
          }),
        );
      }),
    ];
    return () => offs.forEach((f) => f());
  }, [wid, refreshGifs, refreshFields, refreshProfiles]);

  const putProfile = useCallback((p: MemberProfile) => setProfiles((m) => ({ ...m, [p.userId]: p })), []);
  const autoplay = state.user?.autoplayGifs !== false;
  const setAutoplay = useCallback(
    async (v: boolean) => {
      const r = await api.setGifPrefs({ autoplayGifs: v });
      actions.dispatch({ type: 'user', user: r.user });
    },
    [actions],
  );

  const value = useMemo(
    () => ({ gifs, autoplay, setAutoplay, profiles, fields, refreshProfiles, refreshFields, putProfile }),
    [gifs, autoplay, setAutoplay, profiles, fields, refreshProfiles, refreshFields, putProfile],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The OS "Reduce motion" setting. */
export function useReduceMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    AccessibilityInfo.isReduceMotionEnabled()
      .then(setReduce)
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => sub.remove();
  }, []);
  return reduce;
}

/** One person's profile with per-viewer extras (shared channels); refreshes when it changes. */
export function useProfileDetail(userId: string | undefined): MemberProfile | null {
  const { state } = useStore();
  const g = useOptionalGiphy();
  const wid = state.workspace?.id;
  const cached = userId ? g?.profiles[userId] : undefined;
  const [detail, setDetail] = useState<MemberProfile | null>(null);
  useEffect(() => {
    if (!wid || !userId) return;
    let live = true;
    api
      .getProfile(wid, userId)
      .then((r) => live && setDetail(r.profile))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [wid, userId, cached]);
  return detail && detail.userId === userId ? detail : (cached ?? null);
}
