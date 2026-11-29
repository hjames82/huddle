import React, { useEffect, useRef, useState, type RefObject } from 'react';
import { Pressable, StyleSheet, View, type FlatList } from 'react-native';
import { Text } from '../ui/Text';
import { useTheme } from '../theme';
import { timeOf } from '../time';

/** The "New" line above the first unread message. */
export function NewLine() {
  const t = useTheme();
  return (
    <View style={s.line} accessibilityRole="text" accessibilityLabel="New messages">
      <View style={[s.rule, { backgroundColor: t.danger }]} />
      <Text style={{ color: t.danger, fontSize: 12, fontWeight: '700', marginLeft: 8 }}>New</Text>
    </View>
  );
}

/** "5 new messages since 9:41 · Jump · ✕" */
export function UnreadBar({ count, since, onJump, onDismiss }: { count: number; since: string; onJump?: () => void; onDismiss: () => void }) {
  const t = useTheme();
  if (count <= 0) return null;
  return (
    <View style={[s.bar, { backgroundColor: t.accentSoft }]}>
      <Text style={{ color: t.text, flex: 1, fontSize: 13 }}>
        {count} new {count === 1 ? 'message' : 'messages'} since {timeOf(since)}
      </Text>
      {onJump ? (
        <Pressable onPress={onJump} accessibilityRole="button" style={s.barBtn}>
          <Text style={{ color: t.accent, fontWeight: '600' }}>Jump</Text>
        </Pressable>
      ) : null}
      <Pressable onPress={onDismiss} accessibilityRole="button" accessibilityLabel="Dismiss" style={s.barBtn}>
        <Text style={{ color: t.muted }}>✕</Text>
      </Pressable>
    </View>
  );
}

/** Floating "Jump to recent" button. */
export function JumpPill({ label, onPress }: { label: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={[s.pill, { backgroundColor: t.card, borderColor: t.border }]}>
      <Text style={{ color: t.accent, fontWeight: '600' }}>{label} ↓</Text>
    </Pressable>
  );
}

/** Scroll a list to `focusId` once it's loaded, and return it while it should be highlighted. */
export function useFocusScroll<T extends { id: string }>(listRef: RefObject<FlatList<T> | null>, data: T[], focusId: string | null) {
  const [highlight, setHighlight] = useState<string | null>(null);
  const done = useRef<string | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => {
    if (!focusId || done.current === focusId) return;
    const index = data.findIndex((m) => m.id === focusId);
    if (index === -1) return;
    done.current = focusId;
    setHighlight(focusId);
    // Let the list lay out first. (Timers aren't cancelled when `data` changes again.)
    timers.current.push(setTimeout(() => listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: false }), 50));
    timers.current.push(setTimeout(() => setHighlight(null), 2600));
  }, [data, focusId, listRef]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  return highlight;
}

const s = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 6 },
  rule: { flex: 1, height: StyleSheet.hairlineWidth * 2 },
  bar: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 10, marginTop: 6, paddingLeft: 12, borderRadius: 10 },
  barBtn: { paddingHorizontal: 10, paddingVertical: 8 },
  pill: {
    position: 'absolute',
    right: 12,
    bottom: 90,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
    zIndex: 5,
  },
});
