import React from 'react';
import { Platform, Pressable, ScrollView, StyleSheet } from 'react-native';
import { Text } from '../ui/Text';
import type { FormatKind } from '@huddle/shared';
import { useTheme } from '../theme';

const BUTTONS: { kind: FormatKind | 'emoji'; label: string; icon: string; style?: object }[] = [
  { kind: 'bold', label: 'Bold', icon: 'B', style: { fontWeight: '800' } },
  { kind: 'italic', label: 'Italic', icon: 'I', style: { fontStyle: 'italic' } },
  { kind: 'strike', label: 'Strikethrough', icon: 'S', style: { textDecorationLine: 'line-through' } },
  { kind: 'code', label: 'Code', icon: '</>', style: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 13 } },
  { kind: 'link', label: 'Link', icon: '🔗' },
  { kind: 'bullet', label: 'Bulleted list', icon: '•≡' },
  { kind: 'numbered', label: 'Numbered list', icon: '1≡' },
  { kind: 'quote', label: 'Quote', icon: '❝' },
  { kind: 'codeblock', label: 'Code block', icon: '{ }', style: { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 13 } },
  { kind: 'emoji', label: 'Emoji', icon: '☺' },
];

/** Compact, horizontally scrolling formatting row shown above the keyboard while typing. */
export function FormatBar({ onPress }: { onPress: (kind: FormatKind | 'emoji') => void }) {
  const t = useTheme();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
      style={s.bar}
      contentContainerStyle={{ gap: 2, paddingHorizontal: 2 }}
      accessibilityRole="toolbar"
    >
      {BUTTONS.map((b) => (
        <Pressable
          key={b.kind}
          onPress={() => onPress(b.kind)}
          accessibilityRole="button"
          accessibilityLabel={b.label}
          style={({ pressed }) => [s.btn, pressed && { backgroundColor: t.surface }]}
          hitSlop={4}
        >
          <Text style={[{ color: t.muted, fontSize: 16 }, b.style]}>{b.icon}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  bar: { flexGrow: 0, marginBottom: 6 },
  btn: { minWidth: 36, height: 32, paddingHorizontal: 6, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
});
