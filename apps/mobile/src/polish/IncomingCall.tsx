import React, { useEffect, useRef } from 'react';
import { AccessibilityInfo, Animated, Easing, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { HuddleRing } from '@huddle/shared';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { useReduceMotion } from '../giphy';
import { Avatar, IconButton } from '../ui/primitives';
import { Icon, type IconName } from '../ui/Icon';
import { Text } from '../ui/Text';

const STAGE = '#16181C';

/**
 * polish: incoming call UI. A 1:1 or group DM call takes the whole screen (big avatar, who's calling,
 * round Decline / Accept with labels, a soft pulse unless Reduce Motion is on); a channel huddle
 * invite stays a banner so it doesn't take over the conversation you're in.
 */
export function IncomingCall({ ring, onAnswer, onDecline }: { ring: HuddleRing; onAnswer: () => void; onDecline: () => void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { state } = useStore();
  const reduce = useReduceMotion();
  const from = state.members[ring.fromUserId];
  const name = from?.displayName ?? 'Someone';
  const isCall = ring.channelKind === 'dm' || ring.channelKind === 'group_dm';
  const pulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    AccessibilityInfo.announceForAccessibility?.(isCall ? `${name} is calling you` : `${name} invited you to a huddle`);
  }, [ring.huddle.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!isCall || reduce) return;
    const loop = Animated.loop(Animated.timing(pulse, { toValue: 1, duration: 1600, easing: Easing.out(Easing.ease), useNativeDriver: false }));
    loop.start();
    return () => loop.stop();
  }, [isCall, reduce, pulse]);

  if (!isCall)
    return (
      <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { paddingTop: insets.top + 8 }]}>
        <View style={[s.banner, { backgroundColor: t.card, borderColor: t.success }]} accessibilityRole="alert">
          <Avatar name={name} url={from?.avatarUrl} size={40} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontWeight: '900', fontSize: 16 }} numberOfLines={1}>
              {name}
            </Text>
            <Text style={{ color: t.muted, fontSize: 13 }} numberOfLines={2}>
              invited you to a huddle{ring.channelName ? ` in #${ring.channelName}` : ''}
            </Text>
          </View>
          <IconButton icon="x" accessibilityLabel="Decline huddle invite" color={t.danger} filled onPress={onDecline} />
          <IconButton icon="headphones" accessibilityLabel="Join huddle" color="#FFFFFF" style={{ backgroundColor: t.successFill }} onPress={onAnswer} />
        </View>
      </View>
    );

  const scale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.5] });
  const opacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.35, 0] });
  return (
    <View style={[StyleSheet.absoluteFill, s.full, { backgroundColor: STAGE, paddingTop: insets.top + 48, paddingBottom: insets.bottom + 40 }]} accessibilityViewIsModal accessibilityRole="alert">
      <View style={{ alignItems: 'center', gap: 14 }}>
        <Text style={{ color: 'rgba(255,255,255,0.75)', fontSize: 15, fontWeight: '700' }} maxFontSizeMultiplier={1.4}>
          {ring.channelKind === 'group_dm' ? 'Group huddle' : 'Huddle call'}
        </Text>
        <View style={{ width: 132, height: 132, alignItems: 'center', justifyContent: 'center' }}>
          {!reduce ? <Animated.View style={[s.halo, { backgroundColor: t.successFill, transform: [{ scale }], opacity }]} /> : null}
          <Avatar name={name} url={from?.avatarUrl} size={112} />
        </View>
        <Text style={{ color: '#FFFFFF', fontSize: 28, fontWeight: '900', textAlign: 'center' }} numberOfLines={2} maxFontSizeMultiplier={1.3} accessibilityRole="header">
          {name}
        </Text>
        <Text style={{ color: 'rgba(255,255,255,0.75)', fontSize: 16 }} maxFontSizeMultiplier={1.4}>
          is calling you…
        </Text>
      </View>
      <View style={s.actions}>
        <RoundAction icon="phone-off" label="Decline" color="#E5484D" onPress={onDecline} />
        <RoundAction icon="headphones" label="Accept" color={t.successFill} onPress={onAnswer} />
      </View>
    </View>
  );
}

function RoundAction({ icon, label, color, onPress }: { icon: IconName; label: string; color: string; onPress: () => void }) {
  return (
    <View style={{ alignItems: 'center', gap: 10 }}>
      <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [s.round, { backgroundColor: color, opacity: pressed ? 0.85 : 1 }]} hitSlop={8}>
        <Icon name={icon} size={30} color="#FFFFFF" />
      </Pressable>
      <Text style={{ color: '#FFFFFF', fontSize: 15, fontWeight: '700' }} maxFontSizeMultiplier={1.4}>
        {label}
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  banner: { marginHorizontal: 10, padding: 12, borderRadius: 14, borderLeftWidth: 4, flexDirection: 'row', alignItems: 'center', gap: 10, elevation: 6, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 12, shadowOffset: { width: 0, height: 4 } },
  full: { justifyContent: 'space-between', alignItems: 'center', zIndex: 50, elevation: 50 },
  halo: { position: 'absolute', width: 112, height: 112, borderRadius: 56 },
  actions: { flexDirection: 'row', justifyContent: 'space-around', alignSelf: 'stretch', paddingHorizontal: 40 },
  round: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center' },
});
