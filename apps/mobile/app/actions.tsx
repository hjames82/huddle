import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { mergeMessage, type ActionListItem, type Message } from '@huddle/shared';
import { api } from '../src/api';
import { channelLabel, useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { plainText } from '../src/notifications';
import { relative } from '../src/time';
import { subscribe } from '../src/bus';
import { IntentCard } from '../src/actions';
import { Avatar, EmptyState, SegmentedControl, Text } from '../src/components/ui';
import { useOpenDetail, useSelectedDetail } from '../src/layout/panes';

type Tab = 'assigned' | 'waiting';

/** "Assigned to me" and "Waiting on others" (stack screen; the Actions tab uses ActionItemsView). */
export default function ActionItems() {
  return <ActionItemsView />;
}

/** "Assigned to me" and "Waiting on others": action items and replies across every conversation, as v2 action cards. */
export function ActionItemsView({ header }: { header?: (counts: { assigned: number | null; waiting: number | null }) => React.ReactNode }) {
  const t = useTheme();
  const { state } = useStore();
  const wid = state.workspace?.id;
  const meId = state.user?.id;
  const [tab, setTab] = useState<Tab>('assigned');
  const [lists, setLists] = useState<Record<Tab, ActionListItem[] | null>>({ assigned: null, waiting: null });
  const [refreshing, setRefreshing] = useState(false);
  const openDetail = useOpenDetail();
  const selected = useSelectedDetail();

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
      {header?.({ assigned: lists.assigned?.length ?? null, waiting: lists.waiting?.length ?? null })}
      <View style={{ paddingHorizontal: 16, paddingBottom: 10, paddingTop: header ? 0 : 12 }}>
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
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24, gap: 12 }}
        renderItem={({ item }) => {
          const m = live(item.message);
          const author = state.members[m.userId];
          const ch = state.channels.find((c) => c.id === m.channelId);
          const where = ch ? (ch.kind === 'public' || ch.kind === 'private' ? ch.name : ch.kind === 'dm' ? 'a direct message' : channelLabel(ch, state.members, meId)) : item.channelName;
          const open = () => openDetail(m.parentId ? { kind: 'thread', id: m.parentId, focus: m.id } : { kind: 'channel', id: m.channelId, focus: m.id });
          const isSel = !!selected && selected.focus === m.id;
          const body = plainText(m.body, state.members) || m.attachments.map((a) => a.filename).join(', ');
          return (
            <Pressable onPress={open} accessibilityRole="button" accessibilityLabel={`${author?.displayName ?? 'Someone'} in ${where}: ${body}`}
              accessibilityState={selected ? { selected: isSel } : undefined}
              style={({ pressed }) => [isSel && { borderRadius: 18, borderWidth: 2, borderColor: t.accent, margin: -2 }, pressed && { opacity: 0.85 }]}
            >
              {m.intent ? (
                <IntentCard m={m}>
                  <ItemHead name={author?.displayName ?? 'Someone'} url={author?.avatarUrl} where={`${where}${m.parentId ? ' · thread' : ''}`} when={relative(m.createdAt)} />
                  <Text style={{ fontSize: 15, lineHeight: 21, marginTop: 6 }} numberOfLines={3}>
                    {body}
                  </Text>
                </IntentCard>
              ) : null}
            </Pressable>
          );
        }}
      />
    </View>
  );
}

function ItemHead({ name, url, where, when }: { name: string; url?: string | null; where: string; when: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Avatar name={name} url={url} size={26} />
      <Text style={{ fontSize: 14, fontWeight: '800', flexShrink: 1 }} numberOfLines={1}>
        {name}
      </Text>
      <Text style={{ fontSize: 12, color: t.muted, flexShrink: 1 }} numberOfLines={1}>
        in {where} · {when}
      </Text>
    </View>
  );
}
