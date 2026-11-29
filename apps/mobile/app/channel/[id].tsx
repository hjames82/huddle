import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Platform, Pressable, View } from 'react-native';
import { Text } from '../../src/ui/Text';
import { router, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { canPostInChannel, firstUnreadId, type Channel, type Message } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { channelLabel, useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { dayOf } from '../../src/time';
import { MessageItem } from '../../src/components/MessageItem';
import { Composer } from '../../src/components/Composer';
import { TypingIndicator } from '../../src/components/TypingIndicator';
import { useMessageActions } from '../../src/components/useMessageActions';
import { Button, Empty, Loading } from '../../src/components/ui';
import { NewLine, UnreadBar, JumpPill, useFocusScroll } from '../../src/components/UnreadBits';
import { EphemeralNotes } from '../../src/components/CommandBits';
import { localTimeText, useNow } from '../../src/components/PeopleUI';

const GROUP_MS = 5 * 60 * 1000;

export default function ChannelScreen() {
  const { id, focus } = useLocalSearchParams<{ id: string; focus?: string }>();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const { state, actions } = useStore();
  const ws = state.workspace;
  const meId = state.user?.id ?? '';
  const sidebar = state.channels.find((c) => c.id === id);
  const [preview, setPreview] = useState<Channel | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const channel = sidebar ?? preview ?? undefined;
  const list = state.messages[id];
  const listRef = useRef<FlatList<Message>>(null);
  /** Viewing a window around a linked message: newer messages aren't loaded. */
  const [newer, setNewer] = useState(false);
  const [missing, setMissing] = useState(false);
  /** Where you'd read up to when you opened the channel ("New" line). */
  const [unread, setUnread] = useState<{ since: string; count: number } | null>(() =>
    sidebar?.lastReadAt && (sidebar.unreadCount ?? 0) > 0 ? { since: sidebar.lastReadAt, count: sidebar.unreadCount ?? 0 } : null,
  );
  const now = useNow();

  // Non-members (previewing a public channel) need the channel fetched directly.
  useEffect(() => {
    if (!sidebar && ws) api.getChannel(ws.id, id).then((r) => setPreview(r.channel)).catch((e) => Alert.alert('Channel unavailable', errorMessage(e)));
  }, [id, ws?.id, !!sidebar]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setMissing(false);
    setNewer(false);
    if (!focus || !ws) {
      actions.loadMessages(id).catch(() => {});
      return;
    }
    // Opened from a message link: load the history around it.
    api
      .listMessagePage(ws.id, id, { around: focus, limit: 25 })
      .then((r) => {
        actions.dispatch({ type: 'messages', channelId: id, items: r.messages, hasMore: r.hasMore, older: false });
        setNewer(r.hasMoreAfter);
      })
      .catch(() => {
        setMissing(true);
        actions.loadMessages(id).catch(() => {});
      });
  }, [id, focus, ws?.id, actions]); // eslint-disable-line react-hooks/exhaustive-deps

  useFocusEffect(
    useCallback(() => {
      if (sidebar) actions.setActiveChannel(id);
      return () => actions.setActiveChannel(null);
    }, [id, !!sidebar]), // eslint-disable-line react-hooks/exhaustive-deps
  );

  const ma = useMessageActions(channel, {
    onReply: (m) => router.push(`/thread/${m.id}`),
    // Like other chat apps: marking unread takes you back to the list, leaving the channel unread.
    onMarkedUnread: (m) => {
      if (m.parentId && !m.alsoInChannel) return;
      if (router.canGoBack()) router.back();
      else router.replace('/home');
    },
  });

  const data = useMemo(() => (list ? [...list.items].reverse() : []), [list]);
  const covered = !!unread && !!list && (!list.hasMore || (!!list.items[0] && list.items[0].createdAt <= unread.since));
  const dividerId = unread && covered && list ? firstUnreadId(list.items, unread.since, meId) : null;
  const highlight = useFocusScroll(listRef, data, focus ?? null);

  const renderItem = useCallback(
    ({ item, index }: { item: Message; index: number }) => {
      const older = data[index + 1];
      const newDay = !older || dayOf(older.createdAt) !== dayOf(item.createdAt);
      const compact =
        !!older && !newDay && older.userId === item.userId && new Date(item.createdAt).getTime() - new Date(older.createdAt).getTime() < GROUP_MS;
      return (
        <View>
          {newDay ? (
            <View style={{ alignItems: 'center', paddingVertical: 10 }}>
              <Text style={{ color: t.muted, fontSize: 12, fontWeight: '600' }}>{dayOf(item.createdAt)}</Text>
            </View>
          ) : null}
          {item.id === dividerId ? <NewLine /> : null}
          <View style={highlight === item.id ? { backgroundColor: t.mention } : undefined}>
          <MessageItem
            message={item}
            members={state.members}
            meId={meId}
            compact={compact}
            showThreadSummary
            reactionsEnabled={ma.reactionsEnabled}
            onLongPress={ma.open}
            onToggleReaction={ma.toggleReaction}
            onOpenThread={(m) => router.push(`/thread/${m.id}`)}
          />
          </View>
        </View>
      );
    },
    [data, state.members, meId, t.muted, t.mention, ma.reactionsEnabled, ma.open, ma.toggleReaction, dividerId, highlight],
  );

  if (!ws) return null;
  if (!channel) return <Loading />;

  const isDm = channel.kind === 'dm' || channel.kind === 'group_dm';
  const title = isDm ? channelLabel(channel, state.members, meId) : `${channel.kind === 'private' ? '🔒 ' : '# '}${channel.name}`;
  const canPost = canPostInChannel(ws.role, channel);
  const joinable = !channel.isMember && channel.kind === 'public' && ws.role !== 'guest' && !channel.isArchived;

  async function join() {
    try {
      const { channel: c } = await api.joinChannel(ws!.id, id);
      actions.dispatch({ type: 'channel', channel: c });
      actions.setActiveChannel(id);
    } catch (e) {
      Alert.alert('Could not join', errorMessage(e));
    }
  }

  async function loadOlder() {
    if (!list?.hasMore || loadingOlder) return;
    setLoadingOlder(true);
    await actions.loadMessages(id, true).catch(() => {});
    setLoadingOlder(false);
  }

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Stack.Screen
        options={{
          title,
          headerRight: () => (
            <Pressable onPress={() => router.push(`/channel-info/${id}`)} style={{ paddingHorizontal: 8 }} accessibilityLabel="Channel details">
              <Text style={{ color: t.accent, fontSize: 20 }}>ⓘ</Text>
            </Pressable>
          ),
        }}
      />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={headerHeight}>
        {channel.kind === 'dm' && (channel.memberIds ?? []).length === 2 && state.members[(channel.memberIds ?? []).find((u) => u !== meId) ?? '']?.timezone ? (
          <Pressable onPress={() => router.push(`/profile/${(channel.memberIds ?? []).find((u) => u !== meId)}`)} accessibilityRole="button">
            <Text style={{ color: t.muted, fontSize: 13, paddingHorizontal: 16, paddingVertical: 6, borderBottomWidth: 0.5, borderBottomColor: t.border }}>
              🕒 {localTimeText(state.members[(channel.memberIds ?? []).find((u) => u !== meId)!]?.timezone, now)}
            </Text>
          </Pressable>
        ) : null}
        {channel.topic ? (
          <Text numberOfLines={1} style={{ color: t.muted, fontSize: 13, paddingHorizontal: 16, paddingVertical: 6, borderBottomWidth: 0.5, borderBottomColor: t.border }}>
            {channel.topic}
          </Text>
        ) : null}
        {missing ? (
          <Text style={{ color: t.muted, fontSize: 13, padding: 10, textAlign: 'center' }}>That message isn’t available. It may have been deleted.</Text>
        ) : null}
        {unread ? (
          <UnreadBar
            count={unread.count}
            since={unread.since}
            onJump={
              dividerId
                ? () => listRef.current?.scrollToIndex({ index: Math.max(0, data.findIndex((m) => m.id === dividerId)), viewPosition: 0.9 })
                : undefined
            }
            onDismiss={() => setUnread(null)}
          />
        ) : null}
        {!list ? (
          <Loading />
        ) : (
          <FlatList
            ref={listRef}
            onScrollToIndexFailed={(info) => {
              listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
              setTimeout(() => listRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.5, animated: false }), 120);
            }}
            inverted
            data={data}
            keyExtractor={(m) => m.id}
            renderItem={renderItem}
            onEndReached={loadOlder}
            onEndReachedThreshold={0.3}
            keyboardShouldPersistTaps="handled"
            ListFooterComponent={
              loadingOlder ? (
                <ActivityIndicator style={{ margin: 12 }} color={t.accent} />
              ) : !list.hasMore ? (
                <Empty
                  title={isDm ? `This is the start of your conversation` : `Welcome to #${channel.name}`}
                  body={channel.description || (isDm ? 'Messages here are only visible to the people in it.' : undefined)}
                />
              ) : undefined
            }
          />
        )}
        {newer ? (
          <JumpPill
            label="Jump to recent"
            onPress={() => router.setParams({ focus: '' })}
          />
        ) : null}
        <EphemeralNotes channelId={id} />
        <TypingIndicator channelId={id} />
        <View style={{ paddingBottom: Math.max(insets.bottom, 4) }}>
          {channel.isArchived ? (
            <Text style={{ color: t.muted, textAlign: 'center', padding: 14 }}>This channel is archived. You can read it, but not post.</Text>
          ) : joinable ? (
            <View style={{ padding: 12 }}>
              <Text style={{ color: t.muted, textAlign: 'center', marginBottom: 8 }}>You’re previewing #{channel.name}</Text>
              <Button title="Join channel" onPress={join} />
            </View>
          ) : !canPost ? (
            <Text style={{ color: t.muted, textAlign: 'center', padding: 14 }}>Only admins can post in this channel.</Text>
          ) : (
            <Composer
              channel={channel}
              placeholder={isDm ? `Message ${channelLabel(channel, state.members, meId)}` : `Message #${channel.name}`}
              editing={ma.editing && !ma.editing.parentId ? ma.editing : null}
              onDoneEditing={() => ma.setEditing(null)}
              onLeft={() => {
                actions.dispatch({ type: 'channel/remove', id });
                router.back();
              }}
            />
          )}
        </View>
      </KeyboardAvoidingView>
      {ma.sheet}
    </View>
  );
}
