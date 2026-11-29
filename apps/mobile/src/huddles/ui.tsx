import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaInsetsContext, useSafeAreaInsets } from 'react-native-safe-area-context';
import { canStartHuddle, isLive, namesList, type Channel, type Message } from '@huddle/shared';
import { channelLabel, useStore } from '../store';
import { useTheme } from '../theme';
import { Text } from '../ui/Text';
import { Icon } from '../ui/Icon';
import { Avatar, Button, IconButton } from '../ui/primitives';
import { useHuddles } from './state';

/** "12:05" since a time, ticking every second. */
export function useElapsed(since: string | null | undefined) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!since) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [since]);
  if (!since) return '';
  const s = Math.max(0, Math.floor((now - new Date(since).getTime()) / 1000));
  const h = Math.floor(s / 3600);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

/** Channel header action: start a huddle, or join / open the live one. */
export function HuddleHeaderAction({ channel }: { channel: Channel }) {
  const h = useHuddles();
  const { state } = useStore();
  const t = useTheme();
  if (!h || !h.capability.available || !state.workspace) return null;
  const live = h.live.get(channel.id);
  const inThis = h.call?.huddle.channelId === channel.id;
  if (live) {
    return (
      <Pressable
        onPress={() => (inThis ? router.push('/huddle') : h.join(live.id))}
        accessibilityRole="button"
        accessibilityLabel={inThis ? 'Open huddle' : `Join huddle with ${live.participants.length} ${live.participants.length === 1 ? 'person' : 'people'}`}
        style={({ pressed }) => [s.pill, { backgroundColor: t.success, opacity: pressed ? 0.85 : 1 }]}
      >
        <Icon name="headphones" size={15} color="#FFFFFF" />
        <Text style={{ color: '#FFFFFF', fontWeight: '900', fontSize: 14 }}>{inThis ? 'Open' : 'Join'}</Text>
      </Pressable>
    );
  }
  if (!canStartHuddle(state.workspace.role, channel, h.capability)) return null;
  return <IconButton icon="headphones" tone="frame" accessibilityLabel="Start a huddle" onPress={() => h.start(channel.id)} />;
}

/** Green headphones on a conversation row while a huddle is live there. */
export function HuddleRowBadge({ channelId }: { channelId: string }) {
  const h = useHuddles();
  const t = useTheme();
  const live = h?.live.get(channelId);
  if (!live) return null;
  return (
    <View style={[s.rowBadge, { backgroundColor: t.success }]} accessibilityLabel="Huddle live">
      <Icon name="headphones" size={11} color="#FFFFFF" />
    </View>
  );
}

/** The huddle message: live (faces + Join) or the summary afterwards. */
export function HuddleCard({ message }: { message: Message }) {
  const h = useHuddles();
  const { state } = useStore();
  const t = useTheme();
  const id = message.huddleId!;
  const huddle = h?.byId.get(id);
  useEffect(() => {
    if (h && !huddle) h.loadHuddle(id);
  }, [h, huddle, id]);
  const live = isLive(huddle);
  const elapsed = useElapsed(live ? huddle!.startedAt : null);
  const ids = live ? huddle!.participants.map((p) => p.userId) : (huddle?.everJoinedIds ?? []);
  const names = ids.map((u) => state.members[u]?.displayName ?? 'Someone');
  const starter = message.userId === state.user?.id ? 'You' : (state.members[message.userId]?.displayName ?? 'Someone');
  return (
    <View style={[s.card, { borderColor: live ? t.success : t.border, backgroundColor: live ? t.surface : t.card }]}>
      <View style={[s.cardIcon, { backgroundColor: live ? t.success : t.chip }]}>
        <Icon name="headphones" size={17} color={live ? '#FFFFFF' : t.muted} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ fontWeight: '900', fontSize: 15 }}>{live ? `${starter} started a huddle` : message.body}</Text>
        {names.length ? (
          <Text style={{ color: t.muted, fontSize: 13 }} numberOfLines={2}>
            {namesList(names, 3)}
            {live ? ` · ${elapsed}` : ''}
          </Text>
        ) : null}
      </View>
      {live && h?.capability.available && h.call?.huddle.id !== id ? <Button size="sm" title="Join" icon="headphones" onPress={() => h.join(id)} /> : null}
    </View>
  );
}

/**
 * Wraps the app: while you're in a huddle a green strip sits at the very top (tap → huddle
 * screen) and the screens below it start under it (their top safe-area inset is taken by the
 * strip), like a phone call banner. Incoming calls float on top. The tree never changes shape,
 * so navigation state survives calls starting and ending.
 */
export function HuddleFrame({ children }: { children: React.ReactNode }) {
  const h = useHuddles();
  const { state } = useStore();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const elapsed = useElapsed(h?.call?.huddle.startedAt);
  const ring = h?.ring ?? null;
  const call = h?.call ?? null;
  const ch = call ? state.channels.find((c) => c.id === call.huddle.channelId) : undefined;
  const label = ch ? (ch.kind === 'public' || ch.kind === 'private' ? `#${ch.name}` : channelLabel(ch, state.members, state.user?.id)) : 'Huddle';
  void h?.tick;
  const micOn = call?.room.localParticipant.isMicrophoneEnabled ?? false;
  const inner = useMemo(() => (call ? { ...insets, top: 0 } : insets), [call ? 1 : 0, insets]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <View style={{ flex: 1 }}>
      {call ? (
        <Pressable
          onPress={() => router.push('/huddle')}
          accessibilityRole="button"
          accessibilityLabel={`Huddle in ${label}, ${call.state === 'connected' ? elapsed : 'connecting'}. Open`}
          style={[s.bar, { backgroundColor: t.success, paddingTop: insets.top }]}
        >
          <Icon name="headphones" size={15} color="#FFFFFF" />
          <Text style={s.barText} numberOfLines={1}>
            {label} · {call.state === 'connected' ? elapsed : call.state === 'reconnecting' ? 'Reconnecting…' : 'Connecting…'}
          </Text>
          <IconButton icon={micOn ? 'mic' : 'mic-off'} accessibilityLabel={micOn ? 'Mute' : 'Unmute'} color="#FFFFFF" size={18} onPress={h!.toggleMic} />
          <IconButton icon="phone-off" accessibilityLabel="Leave huddle" color="#FFFFFF" size={18} onPress={h!.leave} />
        </Pressable>
      ) : null}
      <SafeAreaInsetsContext.Provider value={inner}>
        <View style={{ flex: 1 }}>{children}</View>
      </SafeAreaInsetsContext.Provider>
      {ring && h ? (
        <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { paddingTop: insets.top + 8 }]}>
          <View style={[s.ring, { backgroundColor: t.card, borderColor: t.success }]} accessibilityRole="alert">
            <Avatar name={state.members[ring.fromUserId]?.displayName ?? '?'} url={state.members[ring.fromUserId]?.avatarUrl} size={40} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontWeight: '900', fontSize: 16 }}>{state.members[ring.fromUserId]?.displayName ?? 'Someone'}</Text>
              <Text style={{ color: t.muted, fontSize: 13 }}>{ring.channelKind === 'dm' ? 'is calling you' : `invited you to a huddle${ring.channelName ? ` in #${ring.channelName}` : ''}`}</Text>
            </View>
            <IconButton icon="phone-off" accessibilityLabel="Decline" color={t.danger} filled onPress={h.decline} />
            <IconButton icon="headphones" accessibilityLabel="Join huddle" color="#FFFFFF" style={{ backgroundColor: t.success }} onPress={h.answer} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  pill: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 32, paddingHorizontal: 10, borderRadius: 16, marginRight: 4 },
  rowBadge: { width: 22, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  card: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 12, borderWidth: 1, marginTop: 4 },
  cardIcon: { width: 34, height: 34, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  ring: { marginHorizontal: 10, padding: 12, borderRadius: 14, borderLeftWidth: 4, flexDirection: 'row', alignItems: 'center', gap: 10, elevation: 6, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 12, shadowOffset: { width: 0, height: 4 } },
  bar: { paddingLeft: 14, paddingRight: 4, minHeight: 40, flexDirection: 'row', alignItems: 'center', gap: 8 },
  barText: { color: '#FFFFFF', fontWeight: '900', fontSize: 14, flex: 1 },
});
