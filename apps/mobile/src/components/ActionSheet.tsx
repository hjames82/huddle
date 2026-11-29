import React, { useEffect, useRef } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme';

export interface SheetAction {
  label: string;
  onPress: () => void;
  destructive?: boolean;
}

/** Cross-platform bottom sheet with an optional emoji row on top. */
export function ActionSheet({
  visible,
  onClose,
  title,
  emojis,
  onEmoji,
  actions,
}: {
  visible: boolean;
  onClose: () => void;
  title?: string;
  emojis?: string[];
  onEmoji?: (e: string) => void;
  actions: SheetAction[];
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  // Ignore the finger-lift from the long-press that opened the sheet.
  const openedAt = useRef(0);
  useEffect(() => {
    if (visible) openedAt.current = Date.now();
  }, [visible]);
  const settled = () => Date.now() - openedAt.current > 350;
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={s.backdrop} onPress={() => settled() && onClose()} accessibilityLabel="Close" />
      <View style={[s.sheet, { backgroundColor: t.card, paddingBottom: insets.bottom + 8 }]}>
        <View style={[s.grabber, { backgroundColor: t.border }]} />
        {title ? (
          <Text numberOfLines={2} style={{ color: t.muted, paddingHorizontal: 20, paddingBottom: 8 }}>
            {title}
          </Text>
        ) : null}
        {emojis && onEmoji ? (
          <View style={s.emojis}>
            {emojis.map((e) => (
              <Pressable
                key={e}
                onPress={() => {
                  if (!settled()) return;
                  onClose();
                  onEmoji(e);
                }}
                style={[s.emoji, { backgroundColor: t.surface }]}
                accessibilityLabel={`React with ${e}`}
              >
                <Text style={{ fontSize: 24 }}>{e}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        {actions.map((a) => (
          <Pressable
            key={a.label}
            onPress={() => {
              if (!settled()) return;
              onClose();
              a.onPress();
            }}
            style={({ pressed }) => [s.action, pressed && { backgroundColor: t.surface }]}
          >
            <Text style={{ fontSize: 17, color: a.destructive ? t.danger : t.text }}>{a.label}</Text>
          </Pressable>
        ))}
        <Pressable onPress={onClose} style={s.action}>
          <Text style={{ fontSize: 17, color: t.muted }}>Cancel</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: { borderTopLeftRadius: 16, borderTopRightRadius: 16, paddingTop: 8 },
  grabber: { width: 40, height: 4, borderRadius: 2, alignSelf: 'center', marginBottom: 10 },
  emojis: { flexDirection: 'row', justifyContent: 'space-around', paddingHorizontal: 12, paddingBottom: 8 },
  emoji: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  action: { paddingHorizontal: 20, paddingVertical: 14 },
});
