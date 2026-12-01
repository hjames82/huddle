import React, { createContext, useContext, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme';
import { Text } from './Text';
import { Icon } from './Icon';
import { IconButton, PillButton } from './primitives';
import type { IconName } from './Icon';

/** True when the header is wide enough for its actions to show a title next to their icon. */
const HeaderLabels = createContext(false);
/** Header width from which toolbar actions show icon + title (inner display, landscape, tablets). */
const LABELS_FROM = 520;

/**
 * A toolbar action for AppHeader's `right`: always an icon and a title. The title is visible when
 * the header has room (wide windows, detail panes) and is the accessibility label otherwise.
 */
export function HeaderAction({ icon, title, onPress, accessibilityLabel, active }: { icon: IconName; title: string; onPress: () => void; accessibilityLabel?: string; active?: boolean }) {
  const labels = useContext(HeaderLabels);
  return <PillButton icon={icon} label={labels ? title : undefined} accessibilityLabel={accessibilityLabel ?? title} onPress={onPress} active={active} />;
}

/** For actions that render their own control: whether AppHeader has room for titles. */
export function useHeaderLabels() {
  return useContext(HeaderLabels);
}

/**
 * Light top bar for screens that draw their own header (channel, thread): back button,
 * a tappable title + subtitle (with an optional leading tile/avatar), and trailing actions.
 * v2: surface colour with a hairline, never a dark coloured frame. Includes the top safe area.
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
  // Sized by its container (a full screen or a detail pane), not the window.
  const [labels, setLabels] = useState(false);
  return (
    <HeaderLabels.Provider value={labels}>
    <View
      style={[s.bar, { backgroundColor: t.bg, borderBottomColor: t.line, paddingTop: insets.top + 4 }]}
      onLayout={(e) => setLabels(e.nativeEvent.layout.width >= LABELS_FROM)}
    >
      {back ? (
        <IconButton
          icon="chevron-left"
          size={26}
          color={t.text}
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
        {titleLeft ? <View>{titleLeft}</View> : null}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={[s.title, { color: t.text }]}>
            {title}
          </Text>
          {subtitle ? (
            <Text numberOfLines={1} style={[s.subtitle, { color: t.muted }]}>
              {subtitle}
            </Text>
          ) : null}
        </View>
      </Pressable>
      <View style={s.right}>{right}</View>
    </View>
    </HeaderLabels.Provider>
  );
}

/**
 * Large-title header for the tabs (iOS large-title feel): a small eyebrow line (e.g. the
 * workspace or the date), the big title, trailing actions, and optional content below
 * (Jump to anything, filter chips).
 */
export function TabHeader({
  title,
  eyebrow,
  detail,
  left,
  right,
  children,
}: {
  title: string;
  /** Small line above the title (workspace, date). */
  eyebrow?: React.ReactNode;
  /** Muted line under the title ("5 things need you"). */
  detail?: string | null;
  left?: React.ReactNode;
  right?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ backgroundColor: t.bg, paddingTop: insets.top + 8, paddingHorizontal: 16, paddingBottom: 10, gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 10, minHeight: 44 }}>
        {left}
        <View style={{ flex: 1, minWidth: 0 }}>
          {eyebrow ? (typeof eyebrow === 'string' ? <Text style={{ color: t.muted, fontSize: 13, fontWeight: '600' }} numberOfLines={1}>{eyebrow}</Text> : eyebrow) : null}
          <Text accessibilityRole="header" numberOfLines={1} style={{ color: t.text, fontSize: 30, lineHeight: 36, fontWeight: '800', letterSpacing: -0.6 }}>
            {title}
          </Text>
        </View>
        {right ? <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2, marginBottom: -2 }}>{right}</View> : null}
      </View>
      {detail ? (
        <Text style={{ color: t.muted, fontSize: 14, marginTop: -6 }} numberOfLines={2}>
          {detail}
        </Text>
      ) : null}
      {children}
    </View>
  );
}

/** Small "‹ Today" link above a large title, for screens reached from a tab (Activity, DMs). */
export function BackLink({ label, to }: { label: string; to: string }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={() => (router.canGoBack() ? router.back() : router.navigate(to as never))}
      accessibilityRole="button"
      accessibilityLabel={`Back to ${label}`}
      hitSlop={10}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 2, alignSelf: 'flex-start', marginLeft: -4, minHeight: 24 }}
    >
      <Icon name="chevron-left" size={18} color={t.accentInk} />
      <Text style={{ color: t.accentInk, fontSize: 14, fontWeight: '700' }}>{label}</Text>
    </Pressable>
  );
}

/** "Jump to anything" field that opens search (top of Today and Conversations). */
export function JumpField({ label = 'Jump to anything', onPress }: { label?: string; onPress?: () => void }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress ?? (() => router.push('/search'))}
      accessibilityRole="search"
      accessibilityLabel={`${label}: search messages, people and conversations`}
      style={({ pressed }) => [s.jump, { backgroundColor: pressed ? t.navActive : t.chip, borderColor: t.line }]}
    >
      <Icon name="search" size={16} color={t.muted} />
      <Text style={{ color: t.muted, fontSize: 15, flex: 1 }} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, paddingBottom: 6, gap: 2, borderBottomWidth: StyleSheet.hairlineWidth },
  titleWrap: { flex: 1, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 2 },
  title: { fontSize: 17, fontWeight: '800', letterSpacing: -0.2 },
  subtitle: { fontSize: 12, marginTop: 1 },
  right: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: 8 },
  jump: { height: 42, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12 },
});
