import React, { useCallback, useLayoutEffect, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { Text } from '../src/ui/Text';
import { router, useFocusEffect, useNavigation } from 'expo-router';
import type { ThreadSummary } from '@huddle/shared';
import { api } from '../src/api';
import { channelLabel, useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { plainText } from '../src/notifications';
import { relative } from '../src/time';
import { Avatar, Badge, EmptyState, IconButton } from '../src/components/ui';

/** Threads you follow, unread first. Tap one to read and reply. */
export default function Threads() {
  const t = useTheme();
  const nav = useNavigation();
  const { state, actions } = useStore();
  const [threads, setThreads] = useState<ThreadSummary[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const wid = state.workspace?.id;
  const enabled = !!state.workspace?.settings.features.threads;

  const load = useCallback(async () => {
    if (!wid || !enabled) return setThreads([]);
    const r = await api.listThreads(wid).catch(() => null);
    if (r) setThreads(r.threads);
  }, [wid, enabled]);

  // Reload when the tab is shown, and whenever a followed thread changes while it's open.
  useFocusEffect(
    useCallback(() => {
      load();
      const sock = actions.getSocket();
      if (!sock) return;
      const fn = (p: { workspaceId: string }) => p.workspaceId === wid && load();
      sock.on('thread.updated', fn);
      return () => {
        sock.off('thread.updated', fn);
      };
    }, [load, actions, wid, state.connected]), // eslint-disable-line react-hooks/exhaustive-deps
  );

  const unread = (threads ?? []).some((x) => x.unreadCount > 0);
  useLayoutEffect(() => {
    nav.setOptions({
      headerRight: () =>
        unread && wid ? (
          <IconButton icon="check-circle" tone="frame" accessibilityLabel="Mark all threads read" onPress={() => api.markAllThreadsRead(wid).then(load).catch(() => {})} />
        ) : null,
    });
  }, [nav, unread, wid, load]);

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <FlatList
        data={threads ?? []}
        keyExtractor={(x) => x.threadId}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await load();
              setRefreshing(false);
            }}
            tintColor={t.accentInk}
          />
        }
        ListEmptyComponent={
          threads ? (
            <EmptyState
              icon="message-square"
              title={enabled ? 'No threads yet' : 'Threads are turned off'}
              body={enabled ? 'Threads you start, reply to, or are mentioned in show up here.' : undefined}
            />
          ) : undefined
        }
        renderItem={({ item }) => {
          const channel = state.channels.find((c) => c.id === item.channelId);
          const place =
            item.channelKind === 'public' || item.channelKind === 'private'
              ? `#${item.channelName}`
              : channel
                ? channelLabel(channel, state.members, state.user?.id)
                : 'Direct message';
          const rootAuthor = state.members[item.root.userId];
          const root = rootAuthor?.displayName ?? 'Someone';
          const last = item.replies.at(-1);
          const lastAuthor = last ? state.members[last.userId] : undefined;
          const bold = item.unreadCount > 0;
          return (
            <Pressable
              onPress={() => router.push(`/thread/${item.threadId}`)}
              accessibilityRole="button"
              accessibilityLabel={`Thread in ${place}${bold ? `, ${item.unreadCount} new` : ''}`}
              style={({ pressed }) => [s.row, { borderBottomColor: t.border, backgroundColor: pressed ? t.surface : 'transparent' }]}
            >
              <View style={s.head}>
                <Text style={{ color: bold ? t.text : t.muted, fontWeight: '900', fontSize: 14, flex: 1 }} numberOfLines={1}>
                  {place}
                </Text>
                <Badge count={item.unreadCount} />
              </View>
              <View style={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>
                <Avatar name={root} url={rootAuthor?.avatarUrl} size={36} />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontWeight: '900', fontSize: 15 }}>{root}</Text>
                  <Text style={{ fontSize: 15, lineHeight: 21 }} numberOfLines={2}>
                    {plainText(item.root.body, state.members) || 'Shared a message'}
                  </Text>
                </View>
              </View>
              {last ? (
                <View style={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
                  <Avatar name={lastAuthor?.displayName ?? '?'} url={lastAuthor?.avatarUrl} size={36} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontWeight: '900', fontSize: 15 }}>{lastAuthor?.displayName ?? 'Someone'}</Text>
                    <Text style={{ fontSize: 15, lineHeight: 21, color: bold ? t.text : t.muted }} numberOfLines={2}>
                      {plainText(last.body, state.members) || 'Sent an attachment'}
                    </Text>
                  </View>
                </View>
              ) : null}
              <Text style={{ color: t.link, fontSize: 14, fontWeight: '900', marginTop: 8, marginLeft: 46 }}>
                {item.root.replyCount} {item.root.replyCount === 1 ? 'reply' : 'replies'}
                <Text style={{ color: t.muted, fontWeight: '400', fontSize: 13 }}>{item.root.lastReplyAt ? `  ${relative(item.root.lastReplyAt)}` : ''}</Text>
              </Text>
            </Pressable>
          );
        }}
      />
    </View>
  );
}

const s = StyleSheet.create({
  row: { paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
