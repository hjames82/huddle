import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { DEFAULT_NOTIFICATION_PREFS, type NotificationPayload, type NotificationPrefs, type PushStatus } from '@huddle/shared';
import { api } from '../lib/api';
import { syncWebPush } from '../lib/webpush';
import { useSocket, useSocketEvent } from './socket';
import { useWorkspace } from './workspace';
import type { PrefsSection } from '../components/Preferences';
import { lazyPage } from '../lib/lazyPage';

// polish: the preferences modal (security, notifications, your data…) loads when first opened.
const PreferencesModal = lazyPage<{ initial: PrefsSection; onClose: () => void }>(() => import('../components/Preferences'), 'PreferencesModal');

interface NotifyState {
  prefs: NotificationPrefs;
  push: PushStatus | null;
  /** Highlight keywords (for rendering message bodies). */
  keywords: string[];
  update: (patch: Partial<NotificationPrefs>) => Promise<void>;
  refresh: () => Promise<void>;
  openPrefs: () => void;
  /** Open Preferences at a section (appearance, notifications, account). */
  openPreferences: (section?: PrefsSection) => void;
}

const Ctx = createContext<NotifyState>({
  prefs: DEFAULT_NOTIFICATION_PREFS,
  push: null,
  keywords: [],
  update: async () => {},
  refresh: async () => {},
  openPrefs: () => {},
  openPreferences: () => {},
});

export const useNotify = () => useContext(Ctx);

let audio: HTMLAudioElement | null = null;
export function playNotificationSound() {
  try {
    audio ??= new Audio('/sounds/notify.wav');
    audio.currentTime = 0;
    audio.volume = 0.6;
    void audio.play().catch(() => {});
  } catch {
    /* autoplay blocked or no audio */
  }
}

/**
 * Notification preferences for the open workspace, plus the in-tab side of notifications:
 * reports which conversation is on screen (so the server doesn't push it), and shows the
 * server's `notification` events as desktop notifications (with a sound) while this tab is
 * in the background. Browser push covers the case where no tab is open at all.
 */
export function NotifyProvider({ children }: { children: ReactNode }) {
  const { wid, activeChannelId } = useWorkspace();
  const { socket, connected } = useSocket();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [prefs, setPrefs] = useState<NotificationPrefs>(DEFAULT_NOTIFICATION_PREFS);
  const [push, setPush] = useState<PushStatus | null>(null);
  const [open, setOpen] = useState<PrefsSection | null>(null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const activeRef = useRef(activeChannelId);
  activeRef.current = activeChannelId;

  const refresh = useCallback(async () => {
    const r = await api.getNotificationPrefs(wid);
    setPrefs(r.prefs);
    setPush(r.push);
  }, [wid]);

  useEffect(() => {
    refresh().catch(() => {});
    syncWebPush().catch(() => {});
  }, [refresh]);

  // Links in notification emails open the preferences (…?preferences=notifications).
  useEffect(() => {
    if (params.get('preferences') === 'notifications') {
      setOpen('notifications');
      params.delete('preferences');
      setParams(params, { replace: true });
    }
  }, [params, setParams]);

  const update = useCallback(
    async (patch: Partial<NotificationPrefs>) => {
      setPrefs((p) => ({ ...p, ...patch }));
      try {
        setPrefs((await api.updateNotificationPrefs(wid, patch)).prefs);
      } catch (e) {
        await refresh().catch(() => {});
        throw e;
      }
    },
    [wid, refresh],
  );

  useSocketEvent('notify.prefs', (p) => {
    if (p.workspaceId === wid) setPrefs(p.prefs);
  });

  // ---- focus reporting
  useEffect(() => {
    if (!socket || !connected) return;
    const report = () =>
      socket.emit('focus', { client: 'web', active: !document.hidden, channelId: !document.hidden ? activeChannelId : null });
    report();
    document.addEventListener('visibilitychange', report);
    return () => document.removeEventListener('visibilitychange', report);
  }, [socket, connected, activeChannelId]);

  // ---- clicks on browser-push notifications (from the service worker)
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const f = (e: MessageEvent) => {
      const path = e.data?.type === 'huddle.open' ? String(e.data.path ?? '') : '';
      if (path.startsWith('/w/')) nav(path);
    };
    navigator.serviceWorker.addEventListener('message', f);
    return () => navigator.serviceWorker.removeEventListener('message', f);
  }, [nav]);

  // ---- in-tab notifications (the server has already applied preferences, DND and focus)
  useSocketEvent('notification', (p: NotificationPayload) => {
    const test = p.reason === 'test';
    const viewing = !document.hidden && activeRef.current === p.channelId;
    if (viewing && !test) return;
    if (p.sound) playNotificationSound();
    if (!(document.hidden || test) || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    try {
      const n = new Notification(p.title, { body: p.body, tag: p.id });
      n.onclick = () => {
        window.focus();
        if (p.path.startsWith('/w/')) nav(p.path);
        n.close();
      };
    } catch {
      /* some browsers disallow the constructor */
    }
  });

  const value: NotifyState = { prefs, push, keywords: prefs.keywords, update, refresh, openPrefs: () => setOpen('notifications'), openPreferences: (s = 'appearance') => setOpen(s) };
  return (
    <Ctx.Provider value={value}>
      {children}
      {open && <PreferencesModal initial={open} onClose={() => setOpen(null)} />}
    </Ctx.Provider>
  );
}
