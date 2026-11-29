import React, { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { DEFAULT_NOTIFICATION_PREFS, type NotificationPayload, type NotificationPrefs, type PushStatus } from '@huddle/shared';
import { api } from './api';
import { subscribe as onEvent } from './bus';
import { useStore } from './store';
import { notify, registerPushToken, setBadge, type PushRegistration } from './notifications';

// ---------------------------------------------------------------- focus (what's on screen)

let focused: string | null = null;
let reporter: (() => void) | null = null;

/** Called by the store when a conversation opens/closes, so the server knows not to push it. */
export function setFocusedChannel(id: string | null) {
  focused = id;
  reporter?.();
}

// ---------------------------------------------------------------- keywords (external store, cheap for message rows)

let keywords: string[] = [];
const kwSubs = new Set<() => void>();
function setKeywords(k: string[]) {
  if (k.join(',') === keywords.join(',')) return;
  keywords = k;
  kwSubs.forEach((f) => f());
}
export function useKeywords(): string[] {
  return useSyncExternalStore(
    (f) => {
      kwSubs.add(f);
      return () => kwSubs.delete(f);
    },
    () => keywords,
  );
}

// ---------------------------------------------------------------- provider

interface NotifyValue {
  prefs: NotificationPrefs;
  push: PushStatus | null;
  registration: PushRegistration | null;
  update: (patch: Partial<NotificationPrefs>) => Promise<void>;
  refresh: () => Promise<void>;
  registerDevice: () => Promise<PushRegistration>;
}

const Ctx = createContext<NotifyValue | null>(null);

export function useNotify() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useNotify outside NotifyProvider');
  return v;
}

/**
 * Notification preferences for the selected workspace, push-token registration, the in-app
 * banner for the server's `notification` events, focus reporting and the app icon badge.
 */
export function NotifyProvider({ children }: { children: React.ReactNode }) {
  const { state, actions } = useStore();
  const wid = state.workspace?.id ?? null;
  const widRef = useRef(wid);
  widRef.current = wid;
  const [prefs, setPrefs] = useState<NotificationPrefs>(DEFAULT_NOTIFICATION_PREFS);
  const [push, setPush] = useState<PushStatus | null>(null);
  const [registration, setRegistration] = useState<PushRegistration | null>(null);

  const refresh = useCallback(async () => {
    if (!wid) return;
    const r = await api.getNotificationPrefs(wid);
    if (widRef.current !== wid) return;
    setPrefs(r.prefs);
    setPush(r.push);
    setKeywords(r.prefs.keywords);
  }, [wid]);

  useEffect(() => {
    setKeywords([]);
    refresh().catch(() => {});
  }, [refresh]);

  const update = useCallback(
    async (patch: Partial<NotificationPrefs>) => {
      if (!wid) return;
      setPrefs((p) => ({ ...p, ...patch }));
      try {
        const r = await api.updateNotificationPrefs(wid, patch);
        setPrefs(r.prefs);
        setKeywords(r.prefs.keywords);
      } catch (e) {
        await refresh().catch(() => {});
        throw e;
      }
    },
    [wid, refresh],
  );

  const registerDevice = useCallback(async () => {
    const r = await registerPushToken();
    setRegistration(r);
    refresh().catch(() => {});
    return r;
  }, [refresh]);

  // Register this phone for push once signed in.
  useEffect(() => {
    if (state.user) registerDevice().catch(() => {});
  }, [state.user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Focus: which conversation is on screen, and whether the app is in the foreground.
  useEffect(() => {
    reporter = () => {
      const active = AppState.currentState === 'active';
      actions.getSocket()?.emit('focus', { client: 'mobile', active, channelId: active ? focused : null });
    };
    reporter();
    const sub = AppState.addEventListener('change', (st) => {
      reporter?.();
      // Keep the icon badge right after reading on this device.
      if (st !== 'active') api.notificationBadge().then((r) => setBadge(r.count)).catch(() => {});
    });
    return () => {
      sub.remove();
      reporter = null;
    };
  }, [actions, state.connected]);

  // Server events.
  useEffect(() => {
    const offPrefs = onEvent('notify.prefs', (p: { workspaceId: string; prefs: NotificationPrefs }) => {
      if (p.workspaceId !== widRef.current) return;
      setPrefs(p.prefs);
      setKeywords(p.prefs.keywords);
    });
    // While the app is open the server doesn't push; show its notification as a banner (unless you're looking at it).
    const offNote = onEvent('notification', (p: NotificationPayload) => {
      if (AppState.currentState !== 'active') return;
      if (p.reason !== 'test' && focused === p.channelId) return;
      notify(p.title, p.body, { workspaceId: p.workspaceId, channelId: p.channelId, messageId: p.messageId, parentId: p.parentId }, { sound: p.sound });
    });
    return () => {
      offPrefs();
      offNote();
    };
  }, []);

  return <Ctx.Provider value={{ prefs, push, registration, update, refresh, registerDevice }}>{children}</Ctx.Provider>;
}
