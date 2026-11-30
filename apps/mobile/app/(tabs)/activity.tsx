import React, { useCallback, useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import type { ActivityItem } from '@huddle/shared';
import { api } from '../../src/api';
import { channelLabel, useStore } from '../../src/store';
import { useCommands } from '../../src/commands';
import { useTheme } from '../../src/theme';
import { plainText } from '../../src/notifications';
import { shortWhen } from '../../src/time';
import { Avatar, BackLink, Chip, EmptyState, Icon, TabHeader, Text, type IconName } from '../../src/components/ui';
import { previewBody } from '../../src/chan';

type Filter = 'all' | 'mention' | 'thread_reply' | 'reminder';
type Entry =
  | { key: string; kind: 'mention' | 'thread_reply'; at: string; item: ActivityItem }
  | { key: string; kind: 'reminder'; at: string; text: string; channelId: string | null };

const FILTERS: { value: Filter; label: string; icon: IconName }[] = [
  { value: 'all', label: 'All', icon: 'inbox' },
  { value: 'mention', label: 'Mentions', icon: 'at-sign' },
  { value: 'thread_reply', label: 'Threads', icon: 'message-square' },
  { value: 'reminder', label: 'Reminders', icon: 'clock' },
];

/** Mentions, replies in your threads and fired reminders, newest first, with filter chips. */
export default function Activity() {
  const t = useTheme();
  const { state } = useStore();
  const cx = useCommands();
  const [items, setItems] = useState<ActivityItem[] | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [refreshing, setRefreshing] = useState(false);
  const wid = state.workspace?.id;
  const meId = state.user?.id;

  // scale: cursor pages; more load as you scroll
  const [cursor, setCursor] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!wid) return;
    const r = await api.activityPage(wid, { limit: 30 }).catch(() => ({ items: [] as ActivityItem[], nextCursor: null }));
    setItems(r.items);
    setCursor(r.nextCursor);
  }, [wid]);
  const loadMore = async () => {
    if (!wid || !cursor) return;
    const c = cursor;
    setCursor(null);
    const r = await api.activityPage(wid, { limit: 30, cursor: c }).catch(() => null);
    if (r) {
      setItems((l) => [...(l ?? []), ...r.items.filter((x) => !(l ?? []).some((y) => y.message.id === x.message.id))]);
      setCursor(r.nextCursor);
    } else setCursor(c);
  };

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  const entries = useMemo(() => {
    const out: Entry[] = (items ?? []).map((i) => ({ key: i.message.id, kind: i.kind, at: i.message.createdAt, item: i }));
    for (const r of cx.reminders) {
      if (r.status !== 'fired' || !r.firedAt) continue;
      out.push({ key: `r-${r.id}`, kind: 'reminder', at: r.firedAt, text: r.text, channelId: r.channelId });
    }
    return out.filter((e) => filter === 'all' || e.kind === filter).sort((a, b) => (a.at < b.at ? 1 : -1));
  }, [items, cx.reminders, filter]);

  const placeOf = (i: ActivityItem) => {
    const c = state.channels.find((x) => x.id === i.message.channelId);
    if (c && (c.kind === 'dm' || c.kind === 'group_dm')) return channelLabel(c, state.members, meId);
    return `#${i.channelName}`;
  };

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <TabHeader title="Activity" eyebrow={<BackLink label="Today" to="/today" />} />
      <View style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border }}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.filters} accessibilityRole="tablist">
          {FILTERS.map((f) => (
            <Chip key={f.value} label={f.label} icon={f.icon} selected={filter === f.value} onPress={() => setFilter(f.value)} />
          ))}
        </ScrollView>
      </View>
      <FlatList
        data={entries}
        keyExtractor={(e) => e.key}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={t.accentInk}
            onRefresh={async () => {
              setRefreshing(true);
              await Promise.all([load(), cx.refreshReminders().catch(() => {})]);
              setRefreshing(false);
            }}
          />
        }
        ListEmptyComponent={
          items ? (
            <EmptyState
              icon="bell"
              title="You’re all caught up"
              body={
                filter === 'reminder'
                  ? 'Reminders that go off show up here.'
                  : filter === 'thread_reply'
                    ? 'Replies to threads you follow show up here.'
                    : 'Mentions and replies to your threads show up here.'
              }
            />
          ) : undefined
        }
        renderItem={({ item: e }) => {
          if (e.kind === 'reminder') {
            return (
              <Pressable
                onPress={() => router.push('/reminders')}
                accessibilityRole="button"
                style={({ pressed }) => [s.row, pressed && { backgroundColor: t.surface }]}
              >
                <View style={[s.iconTile, { backgroundColor: t.accentSoft }]}>
                  <Icon name="clock" size={18} color={t.accentInk} />
                </View>
                <View style={{ flex: 1 }}>
                  <View style={s.line}>
                    <Text style={{ flex: 1, fontSize: 14, color: t.muted }} numberOfLines={1}>
                      Reminder
                    </Text>
                    <Text style={{ fontSize: 12, color: t.muted }}>{shortWhen(e.at)}</Text>
                  </View>
                  <Text style={{ fontSize: 15, lineHeight: 21, fontWeight: '700' }} numberOfLines={2}>
                    {e.text}
                  </Text>
                </View>
              </Pressable>
            );
          }
          const i = e.item;
          const m = i.message;
          const author = state.members[m.userId];
          const name = author?.displayName ?? 'Someone';
          const place = placeOf(i);
          return (
            <Pressable
              onPress={() => (m.parentId ? router.push(`/thread/${m.parentId}?focus=${m.id}`) : router.push(`/channel/${m.channelId}?focus=${m.id}`))}
              accessibilityRole="button"
              accessibilityLabel={`${name} ${i.kind === 'mention' ? 'mentioned you' : 'replied'} in ${place}`}
              style={({ pressed }) => [s.row, pressed && { backgroundColor: t.surface }]}
            >
              <View style={{ width: 36, height: 36 }}>
                <Avatar name={name} url={author?.avatarUrl} size={36} />
                <View style={[s.kind, { backgroundColor: i.kind === 'mention' ? t.badge : t.accent, borderColor: t.bg }]}>
                  <Icon name={i.kind === 'mention' ? 'at-sign' : 'message-square'} size={10} color="#FFFFFF" />
                </View>
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <View style={s.line}>
                  <Text style={{ flex: 1, fontSize: 14, color: t.muted }} numberOfLines={1}>
                    {i.kind === 'mention' ? 'Mention in ' : 'Thread in '}
                    <Text style={{ color: t.text, fontWeight: '700' }}>{place}</Text>
                  </Text>
                  <Text style={{ fontSize: 12, color: t.muted }}>{shortWhen(m.createdAt)}</Text>
                </View>
                <Text style={{ fontSize: 15, fontWeight: '900', marginTop: 1 }} numberOfLines={1}>
                  {name}
                </Text>
                <Text style={{ fontSize: 15, lineHeight: 21, color: t.text }} numberOfLines={2}>
                  {plainText(previewBody(m), state.members) || (m.attachments.length ? 'Shared a file' : '')}
                </Text>
              </View>
            </Pressable>
          );
        }}
      />
    </View>
  );
}

const s = StyleSheet.create({
  filters: { gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  row: { flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  kind: { position: 'absolute', right: -4, bottom: -4, width: 18, height: 18, borderRadius: 9, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  iconTile: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
});
