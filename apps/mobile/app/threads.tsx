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
import { Avatar, Badge, Empty } from '../src/components/ui';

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
          <Pressable
            onPress={() => api.markAllThreadsRead(wid).then(load).catch(() => {})}
            accessibilityRole="button"
            style={{ paddingHorizontal: 16 }}
          >
            <Text style={{ color: t.accent, fontWeight: '600' }}>Mark all read</Text>
          </Pressable>
        ) : null,
    });
  }, [nav, unread, wid, load, t.accent]);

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
            tintColor={t.accent}
          />
        }
        ListEmptyComponent={
          threads ? (
            <Empty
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
          const root = state.members[item.root.userId]?.displayName ?? 'Someone';
          const last = item.replies.at(-1);
          const lastName = last ? state.members[last.userId]?.displayName ?? 'Someone' : '';
          const bold = item.unreadCount > 0;
          return (
            <Pressable
              onPress={() => router.push(`/thread/${item.threadId}`)}
              accessibilityRole="button"
              accessibilityLabel={`Thread in ${place}${bold ? `, ${item.unreadCount} new` : ''}`}
              style={({ pressed }) => [s.row, { borderBottomColor: t.border, backgroundColor: pressed ? t.surface : 'transparent' }]}
            >
              <View style={s.head}>
                <Text style={{ color: t.text, fontWeight: '700', flex: 1 }} numberOfLines={1}>
                  {place}
                </Text>
                {bold ? <Badge count={item.unreadCount} strong /> : null}
              </View>
              <View style={{ flexDirection: 'row', marginTop: 6 }}>
                <Avatar name={root} size={28} />
                <View style={{ flex: 1, marginLeft: 10 }}>
                  <Text style={{ color: t.text, fontWeight: bold ? '700' : '600' }}>{root}</Text>
                  <Text style={{ color: t.text }} numberOfLines={2}>
                    {plainText(item.root.body, state.members) || 'Shared a message'}
                  </Text>
                  {last ? (
                    <Text style={{ color: bold ? t.text : t.muted, marginTop: 4, fontSize: 13 }} numberOfLines={2}>
                      {lastName}: {plainText(last.body, state.members) || 'Sent an attachment'}
                    </Text>
                  ) : null}
                  <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }}>
                    {item.root.replyCount} {item.root.replyCount === 1 ? 'reply' : 'replies'}
                    {item.root.lastReplyAt ? ` · ${relative(item.root.lastReplyAt)}` : ''}
                  </Text>
                </View>
              </View>
            </Pressable>
          );
        }}
      />
    </View>
  );
}

const s = StyleSheet.create({
  row: { paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  head: { flexDirection: 'row', alignItems: 'center' },
});
