import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatWhen, mergeMessage, type ActionListItem, type Message } from '@huddle/shared';
import { api } from '../src/api';
import { channelLabel, useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { plainText } from '../src/notifications';
import { relative } from '../src/time';
import { subscribe } from '../src/bus';
import { IntentLabel, IntentPanel } from '../src/actions';
import { Avatar, EmptyState, SegmentedControl, Text } from '../src/components/ui';

type Tab = 'assigned' | 'waiting';

/** "Assigned to me" and "Waiting on others": action items and replies across every conversation. */
export default function ActionItems() {
  const t = useTheme();
  const { state } = useStore();
  const wid = state.workspace?.id;
  const meId = state.user?.id;
  const [tab, setTab] = useState<Tab>('assigned');
  const [lists, setLists] = useState<Record<Tab, ActionListItem[] | null>>({ assigned: null, waiting: null });
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    if (!wid) return;
    const [a, w] = await Promise.all([api.assignedToMe(wid).catch(() => null), api.waitingOnOthers(wid).catch(() => null)]);
    setLists((l) => ({ assigned: a?.items ?? l.assigned ?? [], waiting: w?.items ?? l.waiting ?? [] }));
  }, [wid]);
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );
  // Ticking Done (here or anywhere) updates the row in place.
  useEffect(
    () =>
      subscribe('message.updated', ({ message }: { message: Message }) =>
        setLists((l) => ({
          assigned: l.assigned?.map((i) => (i.message.id === message.id ? { ...i, message: mergeMessage(i.message, message) } : i)) ?? null,
          waiting: l.waiting?.map((i) => (i.message.id === message.id ? { ...i, message: mergeMessage(i.message, message) } : i)) ?? null,
        })),
      ),
    [],
  );
  // The store's copy changes when you tick Done from this screen.
  const live = (m: Message) => state.messages[m.channelId]?.items.find((x) => x.id === m.id) ?? m;

  const items = lists[tab];
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={{ padding: 12 }}>
        <SegmentedControl<Tab>
          options={[
            { label: `Assigned to me${lists.assigned?.length ? ` (${lists.assigned.length})` : ''}`, value: 'assigned' },
            { label: `Waiting on others${lists.waiting?.length ? ` (${lists.waiting.length})` : ''}`, value: 'waiting' },
          ]}
          value={tab}
          onChange={setTab}
        />
      </View>
      <FlatList
        data={items ?? []}
        keyExtractor={(i) => i.message.id}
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
        ListEmptyComponent={
          items ? (
            tab === 'assigned' ? (
              <EmptyState icon="check-circle" title="Nothing assigned to you" body="When someone tags a message “Action needed” and assigns you, or asks for your reply, it shows up here." />
            ) : (
              <EmptyState icon="clock" title="You're not waiting on anyone" body="Tag a message “Action needed” or “Needs reply” to keep track of who still has to respond." />
            )
          ) : undefined
        }
        renderItem={({ item }) => {
          const m = live(item.message);
          const author = state.members[m.userId];
          const ch = state.channels.find((c) => c.id === m.channelId);
          const where = ch ? (ch.kind === 'public' || ch.kind === 'private' ? `#${ch.name}` : channelLabel(ch, state.members, meId)) : `#${item.channelName}`;
          const due = item.dueAt ? ` · ${item.overdue ? 'Overdue' : 'Due'} ${formatWhen(item.dueAt).replace(/ at .*$/, '')}` : '';
          return (
            <Pressable
              onPress={() => router.push(m.parentId ? `/thread/${m.parentId}?focus=${m.id}` : `/channel/${m.channelId}?focus=${m.id}`)}
              accessibilityRole="button"
              style={({ pressed }) => [s.row, { borderBottomColor: t.border }, pressed && { backgroundColor: t.surface }]}
            >
              <Avatar name={author?.displayName ?? '?'} url={author?.avatarUrl} size={36} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 13, color: item.overdue ? t.danger : t.muted, fontWeight: '700' }} numberOfLines={1}>
                  {where}
                  {m.parentId ? ' · thread' : ''}
                  {due}
                </Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Text style={{ fontSize: 15, fontWeight: '900' }} numberOfLines={1}>
                    {author?.displayName ?? 'Someone'}
                  </Text>
                  <Text style={{ fontSize: 12, color: t.muted }}>{relative(m.createdAt)}</Text>
                  {m.intent ? <IntentLabel kind={m.intent.kind} closed={!!m.intent.closedAt} /> : null}
                </View>
                <Text style={{ fontSize: 15, lineHeight: 21 }} numberOfLines={3}>
                  {plainText(m.body, state.members) || m.attachments.map((a) => a.filename).join(', ')}
                </Text>
                <IntentPanel m={m} />
              </View>
            </Pressable>
          );
        }}
      />
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
});
