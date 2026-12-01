import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Participant } from 'livekit-client';
import { HUDDLE_REACTIONS } from '@huddle/shared';
import { channelLabel, useStore } from '../src/store';
import { Text } from '../src/ui/Text';
import { useTheme } from '../src/theme';
import { Icon, type IconName } from '../src/ui/Icon';
import { Avatar } from '../src/ui/primitives';
import { useHuddles } from '../src/huddles/state';
import { liveKitRN } from '../src/huddles/native';
import { useElapsed } from '../src/huddles/ui';
import { gridColumns } from '@huddle/shared';

/** The huddle you're in: everyone's tiles (camera or avatar), active speaker, controls. */
export default function HuddleScreen() {
  const h = useHuddles();
  const { state } = useStore();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const elapsed = useElapsed(h?.call?.huddle.startedAt);
  const [emoji, setEmoji] = useState(false);
  const call = h?.call;
  useEffect(() => {
    if (!call) router.back();
  }, [call]);
  if (!h || !call) return <View style={{ flex: 1, backgroundColor: STAGE }} />;
  void h.tick;
  const room = call.room;
  const people: Participant[] = [room.localParticipant, ...room.remoteParticipants.values()];
  const ch = state.channels.find((c) => c.id === call.huddle.channelId);
  const label = ch ? (ch.kind === 'public' || ch.kind === 'private' ? `#${ch.name}` : channelLabel(ch, state.members, state.user?.id)) : 'Huddle';
  // Tiles fit the window (the stack pads the side insets): more columns on wide windows, and a
  // tile is never taller than about half the window, so landscape / the Duo inner display work.
  const avail = width - insets.left - insets.right - 16 * 2;
  const cols = people.length <= 1 ? 1 : Math.min(people.length, gridColumns(avail, 220, 4), Math.max(2, Math.ceil(people.length / 2)));
  const tileW = Math.min((avail - 10 * (cols - 1)) / cols, (height * 0.5) / 0.75);
  const lp = room.localParticipant;
  const messageId = call.huddle.messageId;
  const sharing = people.find((p) => {
    const pub = p.getTrackPublication('screen_share' as never);
    return !!pub?.track && !pub.isMuted;
  });
  return (
    <View style={{ flex: 1, backgroundColor: STAGE, paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 12) }}>
      <View style={s.head}>
        <Ctl icon="chevron-down" label="Minimize" onPress={() => router.back()} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: TEXT, fontWeight: '900', fontSize: 17 }} numberOfLines={1}>
            {label}
          </Text>
          <Text style={{ color: SOFT, fontSize: 13 }}>
            {call.state === 'connected' ? elapsed : call.state === 'reconnecting' ? 'Reconnecting…' : 'Connecting…'} · {people.length} {people.length === 1 ? 'person' : 'people'}
          </Text>
        </View>
        <Ctl icon="user-plus" label="Invite people" onPress={() => router.push('/huddle-invite')} />
        {messageId ? <Ctl icon="message-square" label="Huddle thread" onPress={() => router.push(`/thread/${messageId}`)} /> : null}
      </View>
      <ScrollView contentContainerStyle={s.grid}>
        {sharing ? <ScreenTile p={sharing} width={width - 32} name={state.members[sharing.identity]?.displayName ?? sharing.name ?? 'Someone'} /> : null}
        {people.map((p) => (
          <Tile key={p.identity} p={p} width={tileW} me={p.identity === lp.identity} speaking={h.speaking.has(p.identity)} name={state.members[p.identity]?.displayName ?? p.name ?? 'Someone'} avatarUrl={state.members[p.identity]?.avatarUrl} />
        ))}
      </ScrollView>
      <View pointerEvents="none" style={s.reactions}>
        {h.reactions.map((r) => (
          <Text key={r.id} style={s.reaction}>
            {r.emoji} {state.members[r.userId]?.displayName ?? ''}
          </Text>
        ))}
      </View>
      {emoji ? (
        <View style={s.emojiRow}>
          {HUDDLE_REACTIONS.map((e) => (
            <Pressable key={e} onPress={() => (h.sendReaction(e), setEmoji(false))} accessibilityRole="button" accessibilityLabel={`React ${e}`} style={s.emoji}>
              <Text style={{ fontSize: 26 }}>{e}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <View style={s.controls}>
        <Ctl icon="smile" label="Send a reaction" onPress={() => setEmoji((v) => !v)} active={emoji} />
        <Ctl icon={lp.isMicrophoneEnabled ? 'mic' : 'mic-off'} label={lp.isMicrophoneEnabled ? 'Mute' : 'Unmute'} onPress={h.toggleMic} off={!lp.isMicrophoneEnabled} />
        <Ctl icon={lp.isCameraEnabled ? 'video' : 'video-off'} label={lp.isCameraEnabled ? 'Turn off camera' : 'Turn on camera'} onPress={h.toggleCamera} active={lp.isCameraEnabled} />
        {lp.isCameraEnabled ? <Ctl icon="refresh-cw" label="Switch camera" onPress={h.flipCamera} /> : null}
        <Ctl icon={h.speaker ? 'volume-2' : 'phone'} label={h.speaker ? 'Use earpiece' : 'Use speaker'} onPress={h.toggleSpeaker} active={h.speaker} />
        <Ctl icon="phone-off" label="Leave huddle" onPress={h.leave} leave />
      </View>
    </View>
  );
}

// The huddle stage is always dark (same values as the web's --huddle-stage tokens).
const STAGE = '#16181C';
const TILE = '#22252B';
const CTL = '#2F333A';
const TEXT = '#F2F2F3';
const SOFT = 'rgba(242,242,243,0.68)';

function Ctl({ icon, label, onPress, active, off, leave }: { icon: IconName; label: string; onPress: () => void; active?: boolean; off?: boolean; leave?: boolean }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: !!active }}
      hitSlop={4}
      style={({ pressed }) => [s.ctl, { backgroundColor: leave ? t.danger : off ? '#5A2C30' : active ? '#1F5A45' : CTL, opacity: pressed ? 0.8 : 1 }]}
    >
      <Icon name={icon} size={20} color={TEXT} />
    </Pressable>
  );
}

function Tile({ p, width, me, speaking, name, avatarUrl }: { p: Participant; width: number; me: boolean; speaking: boolean; name: string; avatarUrl?: string | null }) {
  const pub = p.getTrackPublication('camera' as never);
  const track = pub && pub.track && !pub.isMuted ? pub.track : undefined;
  const { VideoView } = liveKitRN();
  const t = useTheme();
  return (
    <View style={[s.tile, { width, height: width * 0.75, borderColor: speaking ? t.success : 'transparent' }]} accessibilityLabel={`${name}${p.isMicrophoneEnabled ? '' : ', muted'}${speaking ? ', speaking' : ''}`}>
      {track ? <VideoView videoTrack={track as never} style={StyleSheet.absoluteFill} objectFit="cover" mirror={me} /> : <Avatar name={name} url={avatarUrl} size={Math.min(72, width / 2.5)} />}
      <View style={s.name}>
        {!p.isMicrophoneEnabled ? <Icon name="mic-off" size={11} color="#FFFFFF" /> : null}
        <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '700' }} numberOfLines={1}>
          {name}
          {me ? ' (you)' : ''}
        </Text>
      </View>
    </View>
  );
}

/** Someone's shared screen, full width (phones can watch; sharing from a phone isn't supported yet). */
function ScreenTile({ p, width, name }: { p: Participant; width: number; name: string }) {
  const track = p.getTrackPublication('screen_share' as never)?.track;
  const { VideoView } = liveKitRN();
  if (!track) return null;
  return (
    <View style={[s.tile, { width, height: width * 0.62, borderColor: 'transparent', backgroundColor: '#000' }]} accessibilityLabel={`${name}’s screen`}>
      <VideoView videoTrack={track as never} style={StyleSheet.absoluteFill} objectFit="contain" />
      <View style={s.name}>
        <Icon name="monitor" size={11} color="#FFFFFF" />
        <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '700' }}>{name}’s screen</Text>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 8 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, padding: 16, justifyContent: 'center' },
  tile: { backgroundColor: TILE, borderRadius: 14, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', borderWidth: 3 },
  name: { position: 'absolute', left: 8, bottom: 8, right: 8, flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start' },
  controls: { flexDirection: 'row', justifyContent: 'center', gap: 12, paddingTop: 8, flexWrap: 'wrap' },
  ctl: { width: 52, height: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center' },
  emojiRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 4, paddingHorizontal: 12 },
  emoji: { width: 46, height: 46, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: CTL },
  reactions: { position: 'absolute', left: 16, bottom: 120, gap: 6 },
  reaction: { color: '#FFFFFF', backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 14, overflow: 'hidden', fontWeight: '700' },
});
