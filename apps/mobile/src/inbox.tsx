import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatWhen, hasBroadcast, type AiCapability, type InboxItem, type InboxUpdatedPayload, type SnoozePreset } from '@huddle/shared';
import { api, errorMessage } from './api';
import { subscribe } from './bus';
import { useStore } from './store';
import { Text } from './ui/Text';
import { Icon } from './ui/Icon';
import { useToast } from './ui/Toast';
import { motion } from './ui/motion'; // polish: Reduce Motion

interface InboxState {
  items: InboxItem[];
  snoozed: InboxItem[];
  loaded: boolean;
  count: number;
  ai: AiCapability;
  reload: () => Promise<void>;
  done: (keys: string[]) => Promise<void>;
  snooze: (keys: string[], when: { preset: SnoozePreset } | { until: string }) => Promise<void>;
  restore: (keys: string[]) => Promise<void>;
}

const NO_AI: AiCapability = { enabled: false, configured: false };
const Ctx = createContext<InboxState>({
  items: [],
  snoozed: [],
  loaded: false,
  count: 0,
  ai: NO_AI,
  reload: async () => {},
  done: async () => {},
  snooze: async () => {},
  restore: async () => {},
});
export const useInbox = () => useContext(Ctx);

/**
 * Today for the current workspace, kept live through the store's socket (src/bus.ts):
 * refetches when something could add or clear an item, and applies Done / Snooze made on
 * your other devices straight away. Shows an Undo bar after Done / Snooze.
 */
export function InboxProvider({ children }: { children: React.ReactNode }) {
  const { state } = useStore();
  const toast = useToast();
  const wid = state.workspace?.id ?? null;
  const meId = state.user?.id;
  const [items, setItems] = useState<InboxItem[]>([]);
  const [snoozed, setSnoozed] = useState<InboxItem[]>([]);
  const [ai, setAi] = useState<AiCapability>(NO_AI);
  const [loaded, setLoaded] = useState(false);
  const [undo, setUndo] = useState<{ id: number; text: string; keys: string[] } | null>(null);
  const widRef = useRef(wid);
  const channelsRef = useRef(state.channels);
  channelsRef.current = state.channels;
  widRef.current = wid;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reload = useCallback(async () => {
    const w = widRef.current;
    if (!w) return;
    try {
      const r = await api.inbox(w);
      if (widRef.current !== w) return;
      setItems(r.items);
      setSnoozed(r.snoozed);
      setAi(r.ai);
      setLoaded(true);
    } catch {
      /* offline: keep what we have */
    }
  }, []);
  const soon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void reload(), 400);
  }, [reload]);

  useEffect(() => {
    setItems([]);
    setSnoozed([]);
    setLoaded(false);
    setAi(NO_AI);
    if (wid) void reload();
  }, [wid, reload]);

  // Catch up after reconnecting.
  useEffect(() => {
    if (state.connected) soon();
  }, [state.connected, soon]);

  useEffect(() => {
    const mine = (p: { workspaceId?: string }) => !!p && p.workspaceId === widRef.current;
    const offs = [
      subscribe('message.created', (p: { message: { workspaceId: string; userId: string; channelId: string; mentions: string[]; body: string } }) => {
        const m = p.message;
        if (m.workspaceId !== widRef.current || m.userId === meId) return;
        // Only what can create an item: DMs, mentions, @here/@channel (thread replies come as thread.updated).
        const c = channelsRef.current.find((x) => x.id === m.channelId);
        if (!c || c.kind === 'dm' || c.kind === 'group_dm' || (!!meId && m.mentions.includes(meId)) || hasBroadcast(m.body)) soon();
      }),
      ...['message.deleted', 'channel.read', 'channel.unread', 'thread.updated', 'reminder.updated', 'reminder.removed', 'workspace.updated'].map((e) =>
        subscribe(e, (p) => mine(p) && soon()),
      ),
      subscribe('inbox.updated', (p: InboxUpdatedPayload) => {
        if (!mine(p)) return;
        if (p.change === 'done' || p.change === 'snoozed') {
          const gone = new Set(p.keys);
          setItems((l) => l.filter((i) => !gone.has(i.key)));
        }
        soon();
      }),
    ];
    return () => offs.forEach((f) => f());
  }, [soon, meId]);

  const showUndo = useCallback((text: string, keys: string[]) => {
    const id = Date.now();
    setUndo({ id, text, keys });
    if (undoTimer.current) clearTimeout(undoTimer.current);
    undoTimer.current = setTimeout(() => setUndo((u) => (u?.id === id ? null : u)), 6000);
  }, []);
  const hide = (keys: string[]) => {
    const gone = new Set(keys);
    setItems((l) => l.filter((i) => !gone.has(i.key)));
    setSnoozed((l) => l.filter((i) => !gone.has(i.key)));
  };

  const done = useCallback(
    async (keys: string[]) => {
      if (!wid || !keys.length) return;
      hide(keys);
      try {
        await api.inboxDone(wid, keys);
        showUndo('Marked done', keys);
      } catch (e) {
        toast(errorMessage(e), 'alert-circle');
        void reload();
      }
    },
    [wid, showUndo, toast, reload],
  );
  const snooze = useCallback(
    async (keys: string[], when: { preset: SnoozePreset } | { until: string }) => {
      if (!wid || !keys.length) return;
      hide(keys);
      try {
        const r = await api.inboxSnooze(wid, keys, when);
        showUndo(`Snoozed until ${formatWhen(r.snoozedUntil)}`, keys);
        void reload();
      } catch (e) {
        toast(errorMessage(e), 'alert-circle');
        void reload();
      }
    },
    [wid, showUndo, toast, reload],
  );
  const restore = useCallback(
    async (keys: string[]) => {
      setUndo(null);
      if (!wid) return;
      try {
        await api.inboxRestore(wid, keys);
      } catch (e) {
        toast(errorMessage(e), 'alert-circle');
      }
      void reload();
    },
    [wid, toast, reload],
  );

  const value = useMemo(
    () => ({ items, snoozed, loaded, count: items.length, ai, reload, done, snooze, restore }),
    [items, snoozed, loaded, ai, reload, done, snooze, restore],
  );
  return (
    <Ctx.Provider value={value}>
      {children}
      {undo ? <UndoBar key={undo.id} text={undo.text} onUndo={() => restore(undo.keys)} /> : null}
    </Ctx.Provider>
  );
}

function UndoBar({ text, onUndo }: { text: string; onUndo: () => void }) {
  const insets = useSafeAreaInsets();
  const a = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(a, { toValue: 1, duration: motion(180), useNativeDriver: Platform.OS !== 'web' }).start();
  }, [a]);
  return (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end', alignItems: 'center', paddingBottom: insets.bottom + 72 }]}>
      <Animated.View
        accessibilityLiveRegion="polite"
        style={[s.bar, { opacity: a, transform: [{ translateY: a.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }] }]}
      >
        <Icon name="check-circle" size={16} color="#FFFFFF" />
        <Text style={s.text} numberOfLines={1}>
          {text}
        </Text>
        <Pressable onPress={onUndo} accessibilityRole="button" accessibilityLabel="Undo" hitSlop={10} style={({ pressed }) => [s.undo, pressed && { opacity: 0.7 }]}>
          <Text style={[s.text, { textDecorationLine: 'underline', fontWeight: '900' }]}>Undo</Text>
        </Pressable>
      </Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#1D1C1D',
    borderRadius: 22,
    paddingLeft: 16,
    paddingRight: 8,
    paddingVertical: 8,
    maxWidth: 360,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  text: { color: '#FFFFFF', fontSize: 15, fontWeight: '700', flexShrink: 1 },
  undo: { paddingHorizontal: 8, paddingVertical: 4 },
});
