import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme';
import { Text } from './Text';
import { IconButton } from './primitives';

/**
 * Themed top bar for screens that draw their own header (channel, thread): back button,
 * a tappable title + subtitle, and trailing actions. Includes the top safe area.
 */
export function AppHeader({
  title,
  subtitle,
  titleLeft,
  onTitlePress,
  titleA11y,
  right,
  onBack,
  back = true,
}: {
  title: string;
  subtitle?: string | null;
  titleLeft?: React.ReactNode;
  onTitlePress?: () => void;
  titleA11y?: string;
  right?: React.ReactNode;
  onBack?: () => void;
  back?: boolean;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={[s.bar, { backgroundColor: t.frame, paddingTop: insets.top + 6 }]}>
      {back ? (
        <IconButton
          icon="chevron-left"
          size={24}
          tone="frame"
          accessibilityLabel="Back"
          onPress={onBack ?? (() => (router.canGoBack() ? router.back() : router.replace('/home')))}
        />
      ) : (
        <View style={{ width: 8 }} />
      )}
      <Pressable
        onPress={onTitlePress}
        disabled={!onTitlePress}
        accessibilityRole={onTitlePress ? 'button' : 'header'}
        accessibilityLabel={titleA11y}
        style={s.titleWrap}
      >
        <View style={s.titleRow}>
          {titleLeft}
          <Text numberOfLines={1} style={[s.title, { color: t.onFrame, flexShrink: 1 }]}>
            {title}
          </Text>
        </View>
        {subtitle ? (
          <Text numberOfLines={1} style={[s.subtitle, { color: t.onFrameMuted }]}>
            {subtitle}
          </Text>
        ) : null}
      </Pressable>
      <View style={s.right}>{right}</View>
    </View>
  );
}

/** Large-title header used by the tabs (DMs, Activity, You). */
export function TabHeader({ title, left, right, children }: { title: string; left?: React.ReactNode; right?: React.ReactNode; children?: React.ReactNode }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ backgroundColor: t.frame, paddingTop: insets.top + 10, paddingHorizontal: 16, paddingBottom: 12, gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 36 }}>
        {left}
        <Text accessibilityRole="header" numberOfLines={1} style={{ color: t.onFrame, fontSize: 20, fontWeight: '900', flex: 1 }}>
          {title}
        </Text>
        {right}
      </View>
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, paddingBottom: 6, gap: 2 },
  titleWrap: { flex: 1, minHeight: 44, justifyContent: 'center', paddingHorizontal: 4 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { fontSize: 17, fontWeight: '900' },
  subtitle: { fontSize: 12, marginTop: 1 },
  right: { flexDirection: 'row', alignItems: 'center' },
});
