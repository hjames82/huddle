import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Modal, Platform, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { FormScroll, KeyboardAvoid } from './keyboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme';
import { Text } from './Text';
import { Icon, type IconName } from './Icon';
import { motion } from './motion'; // polish: Reduce Motion
import { SHEET_MAX_WIDTH } from '@huddle/shared';
import { ALL_ORIENTATIONS } from '../layout/adaptive';

const native = Platform.OS !== 'web';

/**
 * Bottom sheet: dimmed backdrop that fades, a panel that slides up, a grabber and an optional
 * title. Tapping the backdrop (or Android back) closes it. Content scrolls when tall.
 */
export function Sheet({
  visible,
  onClose,
  title,
  children,
  maxHeight = 0.85,
  scroll = true,
  footer,
}: {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  /** Fraction of the window height. */
  maxHeight?: number;
  scroll?: boolean;
  footer?: React.ReactNode;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  // Wide windows: a centred sheet of readable width instead of one spanning ~950pt.
  const sheetWidth = Math.min(width - insets.left - insets.right, SHEET_MAX_WIDTH);
  const [mounted, setMounted] = useState(visible);
  const anim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (visible) {
      setMounted(true);
      Animated.timing(anim, { toValue: 1, duration: motion(220), easing: Easing.out(Easing.cubic), useNativeDriver: native }).start();
    } else if (mounted) {
      Animated.timing(anim, { toValue: 0, duration: motion(170), easing: Easing.in(Easing.cubic), useNativeDriver: native }).start(() => setMounted(false));
    }
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!mounted) return null;
  const translateY = anim.interpolate({ inputRange: [0, 1], outputRange: [420, 0] });
  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent supportedOrientations={ALL_ORIENTATIONS}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: t.backdrop, opacity: anim }]}>
        <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" />
      </Animated.View>
      <KeyboardAvoid style={s.dock} pointerEvents="box-none">
        <Animated.View
          accessibilityViewIsModal
          style={[s.sheet, { width: sheetWidth, alignSelf: 'center', backgroundColor: t.card, maxHeight: height * maxHeight, paddingBottom: insets.bottom + 8, transform: [{ translateY }] }]}
        >
          <View style={[s.grabber, { backgroundColor: t.borderStrong }]} />
          {title ? (
            <Text style={[s.title, { color: t.text }]} accessibilityRole="header" numberOfLines={2}>
              {title}
            </Text>
          ) : null}
          {scroll ? (
            <FormScroll fullWidth bounces={false} keyboardShouldPersistTaps="handled" style={{ flexGrow: 0 }}>
              {children}
            </FormScroll>
          ) : (
            children
          )}
          {footer}
        </Animated.View>
      </KeyboardAvoid>
    </Modal>
  );
}

export interface SheetAction {
  label: string;
  onPress: () => void;
  destructive?: boolean;
  icon?: IconName;
  /** Shows a check mark (for option lists). */
  checked?: boolean;
}

/**
 * Action list in a bottom sheet, with an optional quick-reaction row and header (e.g. the
 * message being acted on). Taps that land within 350ms of opening are ignored so the finger
 * lifting off a long-press doesn't trigger an action.
 */
export function ActionSheet({
  visible,
  onClose,
  title,
  header,
  emojis,
  onEmoji,
  onMoreEmoji,
  renderEmoji,
  actions,
}: {
  visible: boolean;
  onClose: () => void;
  title?: string;
  header?: React.ReactNode;
  emojis?: string[];
  onEmoji?: (e: string) => void;
  onMoreEmoji?: () => void;
  renderEmoji?: (e: string) => React.ReactNode;
  actions: SheetAction[];
}) {
  const t = useTheme();
  const openedAt = useRef(0);
  useEffect(() => {
    if (visible) openedAt.current = Date.now();
  }, [visible]);
  const settled = () => Date.now() - openedAt.current > 350;
  return (
    <Sheet visible={visible} onClose={() => settled() && onClose()} title={title}>
      {header}
      {emojis && onEmoji ? (
        <View style={s.emojis} accessibilityRole="toolbar" accessibilityLabel="Quick reactions">
          {emojis.map((e) => (
            <Pressable
              key={e}
              onPress={() => {
                if (!settled()) return;
                onClose();
                onEmoji(e);
              }}
              style={({ pressed }) => [s.emoji, { backgroundColor: pressed ? t.borderStrong : t.chip }]}
              accessibilityRole="button"
              accessibilityLabel={`React with ${e}`}
            >
              {renderEmoji ? renderEmoji(e) : <Text style={{ fontSize: 24 }}>{e}</Text>}
            </Pressable>
          ))}
          {onMoreEmoji ? (
            <Pressable
              onPress={() => {
                if (!settled()) return;
                onClose();
                onMoreEmoji();
              }}
              style={({ pressed }) => [s.emoji, { backgroundColor: pressed ? t.borderStrong : t.chip }]}
              accessibilityRole="button"
              accessibilityLabel="Add reaction"
            >
              <Icon name="smile" size={22} color={t.muted} />
              <View style={[s.plus, { backgroundColor: t.chip }]}>
                <Icon name="plus" size={11} color={t.muted} />
              </View>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {(emojis && onEmoji) || header ? <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.border, marginBottom: 4 }} /> : null}
      {actions.map((a) => (
        <Pressable
          key={a.label}
          onPress={() => {
            if (!settled()) return;
            onClose();
            a.onPress();
          }}
          accessibilityRole="button"
          accessibilityState={a.checked !== undefined ? { checked: a.checked } : undefined}
          style={({ pressed }) => [s.action, pressed && { backgroundColor: t.surface }]}
        >
          {a.icon ? (
            <View style={[s.actionIcon, { backgroundColor: a.destructive ? t.hotSoft : t.chip }]}>
              <Icon name={a.icon} size={17} color={a.destructive ? t.danger : t.text} />
            </View>
          ) : null}
          <Text style={{ fontSize: 16, fontWeight: '500', color: a.destructive ? t.danger : t.text, flex: 1 }}>{a.label}</Text>
          {a.checked ? <Icon name="check" size={20} color={t.accentInk} /> : null}
        </Pressable>
      ))}
    </Sheet>
  );
}

const s = StyleSheet.create({
  dock: { flex: 1, justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingTop: 8, shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 16, elevation: 16 },
  grabber: { width: 36, height: 5, borderRadius: 3, alignSelf: 'center', marginBottom: 8 },
  title: { fontSize: 18, fontWeight: '800', letterSpacing: -0.2, paddingHorizontal: 20, paddingTop: 6, paddingBottom: 10 },
  emojis: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 4, paddingBottom: 14 },
  emoji: { width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center' },
  plus: { position: 'absolute', right: 6, bottom: 6, width: 14, height: 14, borderRadius: 7, alignItems: 'center', justifyContent: 'center' },
  action: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 52, paddingHorizontal: 20 },
  actionIcon: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
});
