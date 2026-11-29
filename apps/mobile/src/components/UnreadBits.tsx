import React, { useEffect, useRef, useState, type RefObject } from 'react';
import { Pressable, StyleSheet, View, type FlatList } from 'react-native';
import { Text } from '../ui/Text';
import { useTheme } from '../theme';
import { Icon } from '../ui/Icon';
import { timeOf } from '../time';

/** The red "New" line above the first unread message. */
export function NewLine() {
  const t = useTheme();
  return (
    <View style={s.line} accessibilityRole="text" accessibilityLabel="New messages">
      <View style={[s.rule, { backgroundColor: t.badge }]} />
      <View style={[s.newTag, { backgroundColor: t.badge }]}>
        <Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '900' }}>New</Text>
      </View>
    </View>
  );
}

/** "Today" / "Monday, Mar 3" pill between two hairlines. */
export function DayDivider({ label }: { label: string }) {
  const t = useTheme();
  return (
    <View style={s.day} accessibilityRole="header">
      <View style={[s.dayRule, { backgroundColor: t.border }]} />
      <View style={[s.dayPill, { borderColor: t.borderStrong, backgroundColor: t.bg }]}>
        <Text style={{ fontSize: 12, fontWeight: '900' }}>{label}</Text>
      </View>
      <View style={[s.dayRule, { backgroundColor: t.border }]} />
    </View>
  );
}

/** "5 new messages since 9:41 · Jump · ✕" */
export function UnreadBar({ count, since, onJump, onDismiss }: { count: number; since: string; onJump?: () => void; onDismiss: () => void }) {
  const t = useTheme();
  if (count <= 0) return null;
  return (
    <View style={[s.bar, { backgroundColor: t.accent }]}>
      <Pressable onPress={onJump} disabled={!onJump} accessibilityRole="button" style={s.barMain}>
        <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '700' }} numberOfLines={1}>
          {count} new {count === 1 ? 'message' : 'messages'} since {timeOf(since)}
        </Text>
        {onJump ? <Icon name="arrow-up" size={16} color="#FFFFFF" /> : null}
      </Pressable>
      <Pressable onPress={onDismiss} accessibilityRole="button" accessibilityLabel="Mark as read and dismiss" style={s.barBtn} hitSlop={6}>
        <Text style={{ color: '#FFFFFF', fontSize: 14, fontWeight: '900' }}>Dismiss</Text>
      </Pressable>
    </View>
  );
}

/** Floating "Jump to recent" button. */
export function JumpPill({ label, onPress }: { label: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="button" style={[s.pill, { backgroundColor: t.card, borderColor: t.borderStrong }]}>
      <Text style={{ fontWeight: '900', fontSize: 14 }}>{label}</Text>
      <Icon name="arrow-down" size={16} color={t.text} />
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
  line: { flexDirection: 'row', alignItems: 'center', paddingLeft: 16, marginTop: 8, marginBottom: 2 },
  rule: { flex: 1, height: 1 },
  newTag: { borderTopLeftRadius: 4, borderBottomLeftRadius: 4, paddingHorizontal: 8, paddingVertical: 1 },
  day: { flexDirection: 'row', alignItems: 'center', marginVertical: 8 },
  dayRule: { flex: 1, height: 1 },
  dayPill: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 3 },
  bar: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 12, marginTop: 8, borderRadius: 18, minHeight: 36, overflow: 'hidden' },
  barMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 14, minHeight: 36 },
  barBtn: { paddingHorizontal: 14, minHeight: 36, justifyContent: 'center' },
  pill: {
    position: 'absolute',
    alignSelf: 'center',
    bottom: 110,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 16,
    minHeight: 40,
    zIndex: 5,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
});
