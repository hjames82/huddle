import React, { useCallback, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import type { SearchResult } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { channelLabel, useStore } from '../src/store';
import { useCommands } from '../src/commands';
import { useTheme } from '../src/theme';
import { plainText } from '../src/notifications';
import { relative } from '../src/time';
import { Avatar, EmptyState, IconButton, ListRow, Text, useToast } from '../src/components/ui';
import { previewBody } from '../src/chan';

/** Messages you saved for later, newest first. */
export default function Later() {
  const t = useTheme();
  const { state, actions } = useStore();
  const cx = useCommands();
  const toast = useToast();
  const wid = state.workspace?.id;
  const meId = state.user?.id;
  const [items, setItems] = useState<SearchResult[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // scale: cursor pages; more load as you scroll
  const [cursor, setCursor] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!wid) return;
    const r = await api.savedPage(wid, { limit: 30 }).catch(() => null);
    if (r) {
      setItems(r.items);
      setCursor(r.nextCursor);
    }
  }, [wid]);
  const loadMore = async () => {
    if (!wid || !cursor) return;
    const c = cursor;
    setCursor(null);
    const r = await api.savedPage(wid, { limit: 30, cursor: c }).catch(() => null);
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

  async function unsave(id: string) {
    if (!wid) return;
    try {
      await api.setSaved(wid, id, false);
      actions.dispatch({ type: 'message/patch', id, patch: { saved: false } });
      setItems((l) => (l ?? []).filter((x) => x.message.id !== id));
      toast('Removed from Later', 'bookmark');
    } catch (e) {
      Alert.alert('Could not remove', errorMessage(e));
    }
  }

  const upcoming = cx.reminders.filter((r) => r.status !== 'completed').length;
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <FlatList
        data={items ?? []}
        keyExtractor={(i) => i.message.id}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={t.accentInk}
            onRefresh={async () => {
              setRefreshing(true);
              await load();
              setRefreshing(false);
            }}
          />
        }
        ListHeaderComponent={
          <ListRow icon="clock" title="Reminders" value={upcoming ? `${upcoming}` : undefined} onPress={() => router.push('/reminders')} chevron style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border }} />
        }
        ListEmptyComponent={items ? <EmptyState icon="bookmark" title="Nothing saved yet" body="Long-press a message and choose Save for later to keep it here." /> : undefined}
        renderItem={({ item }) => {
          const m = item.message;
          const author = state.members[m.userId];
          const ch = state.channels.find((c) => c.id === m.channelId);
          const where = ch ? (ch.kind === 'public' || ch.kind === 'private' ? `#${ch.name}` : channelLabel(ch, state.members, meId)) : `#${item.channelName}`;
          return (
            <Pressable
              onPress={() => router.push(m.parentId ? `/thread/${m.parentId}?focus=${m.id}` : `/channel/${m.channelId}?focus=${m.id}`)}
              accessibilityRole="button"
              style={({ pressed }) => [s.row, { borderBottomColor: t.border }, pressed && { backgroundColor: t.surface }]}
            >
              <Avatar name={author?.displayName ?? '?'} url={author?.avatarUrl} size={36} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 13, color: t.muted, fontWeight: '700' }} numberOfLines={1}>
                  {where}
                  {m.parentId ? ' · thread' : ''}
                </Text>
                <Text style={{ fontSize: 15 }} numberOfLines={1}>
                  <Text style={{ fontWeight: '900' }}>{author?.displayName ?? 'Someone'}</Text>
                  <Text style={{ fontSize: 12, color: t.muted }}>{`  ${relative(m.createdAt)}`}</Text>
                </Text>
                <Text style={{ fontSize: 15, lineHeight: 21 }} numberOfLines={3}>
                  {plainText(previewBody(m), state.members) || m.attachments.map((a) => a.filename).join(', ')}
                </Text>
              </View>
              <IconButton icon="check-circle" accessibilityLabel="Remove from Later" onPress={() => unsave(m.id)} />
            </Pressable>
          );
        }}
      />
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', gap: 10, paddingLeft: 16, paddingRight: 4, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
});
