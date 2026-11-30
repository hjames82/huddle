import React, { useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { canStartDirectMessage, type Channel } from '@huddle/shared';
import { channelLabel, useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { usePeople } from '../../src/people';
import { plainText } from '../../src/notifications';
import { shortWhen } from '../../src/time';
import { useDmPreviews } from '../../src/dmPreviews';
import { DmAvatar, isDmChannel } from '../../src/components/ConversationRow';
import { BackLink, Badge, EmptyState, Icon, IconButton, TabHeader, Text, TextInput } from '../../src/components/ui';

/** Direct messages, newest first, with the last message and when it was sent. */
export default function DirectMessages() {
  const t = useTheme();
  const { state, actions } = useStore();
  const { sidebar } = usePeople();
  const [q, setQ] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const meId = state.user?.id;
  const ws = state.workspace;
  const dms = useMemo(() => state.channels.filter(isDmChannel), [state.channels]);
  const latest = useDmPreviews(dms);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const when = (c: Channel) => latest(c)?.createdAt ?? sidebar.lastActivity[c.id] ?? c.createdAt;
    return dms
      .filter((c) => !needle || channelLabel(c, state.members, meId).toLowerCase().includes(needle))
      .sort((a, b) => (when(a) < when(b) ? 1 : when(a) > when(b) ? -1 : 0));
  }, [dms, q, latest, sidebar.lastActivity, state.members, meId]);

  if (!ws) return null;
  const canStart = canStartDirectMessage(ws.role, ws.settings);

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <TabHeader
        title="Direct messages"
        eyebrow={<BackLink label="Conversations" to="/home" />}
        right={canStart ? <IconButton icon="edit" tone="frame" accessibilityLabel="New message" onPress={() => router.push('/new-dm')} /> : null}
      >
        <View style={[s.find, { backgroundColor: t.chip, borderColor: t.line }]}>
          <Icon name="search" size={16} color={t.muted} />
          <TextInput
            value={q}
            onChangeText={setQ}
            placeholder="Find a DM"
            placeholderTextColor={t.muted}
            autoCorrect={false}
            autoCapitalize="none"
            accessibilityLabel="Find a direct message"
            style={{ flex: 1, color: t.text, fontSize: 15, paddingVertical: 8 }}
          />
        </View>
      </TabHeader>
      <FlatList
        data={rows}
        keyExtractor={(c) => c.id}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={t.accentInk}
            onRefresh={async () => {
              setRefreshing(true);
              await actions.refreshChannels().catch(() => {});
              setRefreshing(false);
            }}
          />
        }
        ListEmptyComponent={
          <EmptyState
            icon="message-circle"
            title={q ? 'No conversations match' : 'No direct messages yet'}
            body={q ? undefined : 'Talk one-on-one or in a small group.'}
            action={!q && canStart ? { label: 'New message', onPress: () => router.push('/new-dm') } : undefined}
          />
        }
        renderItem={({ item: c }) => {
          const m = latest(c);
          const label = channelLabel(c, state.members, meId);
          const unread = !c.muted && ((c.unreadCount ?? 0) > 0 || (c.mentionCount ?? 0) > 0);
          const count = c.muted ? 0 : Math.max(c.unreadCount ?? 0, c.mentionCount ?? 0);
          const author = m ? (m.userId === meId ? 'You' : c.kind === 'group_dm' ? state.members[m.userId]?.displayName.split(' ')[0] : null) : null;
          const text = m ? plainText(m.body, state.members) || (m.attachments.length ? `Sent ${m.attachments.length === 1 ? 'a file' : `${m.attachments.length} files`}` : '') : '';
          const preview = m === undefined ? ' ' : m === null ? 'No messages yet' : `${author ? `${author}: ` : ''}${text}`;
          return (
            <Pressable
              onPress={() => router.push(`/channel/${c.id}`)}
              accessibilityRole="button"
              accessibilityLabel={`${label}${count ? `, ${count} unread` : ''}. ${preview}`}
              style={({ pressed }) => [s.row, pressed && { backgroundColor: t.surface }]}
            >
              <DmAvatar channel={c} size={40} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <View style={s.top}>
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: 16, fontWeight: unread ? '800' : '600', color: c.muted ? t.faint : t.text }}>
                    {label}
                  </Text>
                  {m ? <Text style={{ fontSize: 12, color: unread ? t.text : t.muted, fontWeight: unread ? '700' : '400' }}>{shortWhen(m.createdAt)}</Text> : null}
                </View>
                <View style={s.top}>
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, color: unread ? t.text : t.muted }}>
                    {preview}
                  </Text>
                  {c.muted ? <Icon name="bell-off" size={14} color={t.faint} /> : <Badge count={count} />}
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
  find: { height: 42, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10, minHeight: 64 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
