import React, { useCallback, useState } from 'react';
import { Pressable, RefreshControl, SectionList, StyleSheet, View } from 'react-native';
import { router, Stack, useFocusEffect } from 'expo-router';
import type { UnreadGroup } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { channelLabel, useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { MessageItem } from '../src/components/MessageItem';
import { Button, ChannelIcon, EmptyState, Text, useToast } from '../src/components/ui';
import { DmAvatar } from '../src/components/ConversationRow';

/** chan: "All unreads" — unread messages grouped by conversation, with Mark as read per group. */
export default function AllUnreads() {
  const t = useTheme();
  const toast = useToast();
  const { state, actions } = useStore();
  const ws = state.workspace;
  const meId = state.user?.id ?? '';
  const [groups, setGroups] = useState<UnreadGroup[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!ws) return;
    try {
      setGroups((await api.allUnreads(ws.id)).groups);
    } catch (e) {
      toast(errorMessage(e));
    }
  }, [ws?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  async function markRead(cid: string) {
    if (!ws) return;
    try {
      const r = await api.markRead(ws.id, cid);
      actions.dispatch({ type: 'channel/read', id: cid, lastReadAt: r.lastReadAt });
      setGroups((l) => l?.filter((g) => g.channel.id !== cid) ?? l);
    } catch (e) {
      toast(errorMessage(e));
    }
  }

  if (!ws) return null;
  const sections = (groups ?? []).map((g) => ({ key: g.channel.id, group: g, data: g.messages }));
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Stack.Screen
        options={{
          title: 'All unreads',
          headerRight: groups?.length
            ? () => (
                <Button
                  kind="ghost"
                  size="sm"
                  title="Mark all read"
                  onPress={() => void Promise.all(groups.map((g) => markRead(g.channel.id))).then(() => toast('All caught up'))}
                />
              )
            : undefined,
        }}
      />
      <SectionList
        sections={sections}
        keyExtractor={(m) => m.id}
        stickySectionHeadersEnabled
        refreshControl={<RefreshControl refreshing={refreshing} tintColor={t.accentInk} onRefresh={async () => (setRefreshing(true), await load(), setRefreshing(false))} />}
        ListEmptyComponent={
          groups === null ? undefined : <EmptyState icon="check-circle" title="You’re all caught up" body="Unread messages from your channels and direct messages collect here. Muted conversations are left out." />
        }
        renderSectionHeader={({ section }) => {
          const g = section.group;
          const isDm = g.channel.kind === 'dm' || g.channel.kind === 'group_dm';
          const label = isDm ? channelLabel(g.channel, state.members, meId) : g.channel.name;
          return (
            <View style={[s.head, { backgroundColor: t.surface, borderBottomColor: t.border, borderTopColor: t.border }]}>
              <Pressable
                style={s.title}
                accessibilityRole="button"
                accessibilityLabel={`Open ${label}, ${g.unreadCount} unread`}
                onPress={() => router.push(`/channel/${g.channel.id}`)}
              >
                {isDm ? <DmAvatar channel={g.channel} size={22} /> : <ChannelIcon channel={g.channel} size={22} />}
                <View style={{ flex: 1 }}>
                  <Text style={{ fontWeight: '900', fontSize: 15 }} numberOfLines={1}>
                    {label}
                  </Text>
                  <Text style={{ color: t.muted, fontSize: 12 }}>{`${g.unreadCount} new ${g.unreadCount === 1 ? 'message' : 'messages'}`}</Text>
                </View>
              </Pressable>
              <Button kind="secondary" size="sm" icon="check" title="Mark as read" onPress={() => void markRead(g.channel.id)} />
            </View>
          );
        }}
        renderItem={({ item, index, section }) => {
          const prev = section.data[index - 1];
          return (
            <MessageItem
              message={item}
              members={state.members}
              meId={meId}
              compact={!!prev && prev.userId === item.userId && +new Date(item.createdAt) - +new Date(prev.createdAt) < 5 * 60_000}
              reactionsEnabled={false}
              onLongPress={() => router.push(`/channel/${item.channelId}?focus=${item.id}`)}
              onToggleReaction={() => {}}
              onOpenThread={(m) => router.push(`/thread/${m.id}`)}
            />
          );
        }}
      />
    </View>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderTopWidth: StyleSheet.hairlineWidth },
  title: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
});
