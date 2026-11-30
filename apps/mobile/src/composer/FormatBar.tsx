import React from 'react';
import { Pressable, ScrollView, StyleSheet } from 'react-native';
import type { FormatKind } from '@huddle/shared';
import { useTheme } from '../theme';
import { Text } from '../ui/Text';
import { Icon, type IconName } from '../ui/Icon';

type Btn = { kind: FormatKind; label: string; icon?: IconName; glyph?: string; style?: object };
const BUTTONS: Btn[] = [
  { kind: 'bold', label: 'Bold', icon: 'bold' },
  { kind: 'italic', label: 'Italic', icon: 'italic' },
  { kind: 'strike', label: 'Strikethrough', glyph: 'S', style: { textDecorationLine: 'line-through', fontWeight: '700' } },
  { kind: 'link', label: 'Link', icon: 'link' },
  { kind: 'numbered', label: 'Numbered list', glyph: '1.', style: { fontWeight: '900' } },
  { kind: 'bullet', label: 'Bulleted list', icon: 'list' },
  { kind: 'quote', label: 'Quote', glyph: '“', style: { fontSize: 22, fontWeight: '900', marginTop: 6 } },
  { kind: 'code', label: 'Code', icon: 'code' },
  { kind: 'codeblock', label: 'Code block', icon: 'terminal' },
];

/** Formatting row toggled by the composer's "Aa" button. */
export function FormatBar({ onPress }: { onPress: (kind: FormatKind) => void }) {
  const t = useTheme();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="always"
      style={[s.bar, { backgroundColor: t.surface, borderColor: t.border }]}
      contentContainerStyle={{ gap: 2, paddingHorizontal: 4 }}
      accessibilityRole="toolbar"
      accessibilityLabel="Formatting"
    >
      {BUTTONS.map((b) => (
        <Pressable
          key={b.kind}
          onPress={() => onPress(b.kind)}
          accessibilityRole="button"
          accessibilityLabel={b.label}
          style={({ pressed }) => [s.btn, pressed && { backgroundColor: t.chip }]}
        >
          {b.icon ? <Icon name={b.icon} size={18} color={t.muted} /> : <Text style={[{ color: t.muted, fontSize: 17}, b.style]}>{b.glyph}</Text>}
        </Pressable>
      ))}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  bar: { flexGrow: 0, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, marginBottom: 6 },
  btn: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
});
