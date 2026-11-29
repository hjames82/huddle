import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, KeyboardAvoidingView, Platform, StyleSheet, View } from 'react-native';
import { Text } from '../../src/ui/Text';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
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
import { WorkflowShortcutsAction } from '../../src/workflows';
import { AppHeader, Avatar, Button, ChannelIcon, Empty, Icon, IconButton, Loading } from '../../src/components/ui';
import { SummarizeAction } from '../../src/components/AiSummary';
import { DmAvatar } from '../../src/components/ConversationRow';
import { useCommands } from '../../src/commands';
import { DayDivider, NewLine, UnreadBar, JumpPill, useFocusScroll } from '../../src/components/UnreadBits';
import { EphemeralNotes } from '../../src/components/CommandBits';
import { localTimeText, useNow } from '../../src/components/PeopleUI';
import { HuddleHeaderAction } from '../../src/huddles/ui';
import { BookmarksRow } from '../../src/collab';

const GROUP_MS = 5 * 60 * 1000;

export default function ChannelScreen() {
  const { id, focus } = useLocalSearchParams<{ id: string; focus?: string }>();
  const t = useTheme();
  const insets = useSafeAreaInsets();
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
  const cx = useCommands();
  // Opened before the sidebar loaded (e.g. a link): take the read position once it arrives.
  const unreadInit = useRef(!!sidebar);
  useEffect(() => {
    if (unreadInit.current || !sidebar) return;
    unreadInit.current = true;
    if (sidebar.lastReadAt && (sidebar.unreadCount ?? 0) > 0) setUnread({ since: sidebar.lastReadAt, count: sidebar.unreadCount ?? 0 });
  }, [sidebar]);
  const [memberCount, setMemberCount] = useState<number | undefined>(undefined);

  useEffect(() => {
    if (!ws || channel?.memberCount !== undefined || (channel && channel.kind !== 'public' && channel.kind !== 'private')) return;
    api
      .channelMembers(ws.id, id)
      .then((r) => setMemberCount(r.userIds.length))
      .catch(() => {});
  }, [id, ws?.id, channel?.kind, channel?.memberCount]); // eslint-disable-line react-hooks/exhaustive-deps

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
        !!older && !newDay && older.userId === item.userId && (older.app?.username ?? null) === (item.app?.username ?? null) && new Date(item.createdAt).getTime() - new Date(older.createdAt).getTime() < GROUP_MS;
      return (
        <View>
          {newDay ? <DayDivider label={dayOf(item.createdAt)} /> : null}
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
            onAddReaction={ma.react}
            onOpenThread={(m) => router.push(`/thread/${m.id}`)}
            />
          </View>
        </View>
      );
    },
    [data, state.members, meId, t.mention, ma.reactionsEnabled, ma.open, ma.react, ma.toggleReaction, dividerId, highlight],
  );

  if (!ws) return null;
  if (!channel) return <Loading />;

  const isDm = channel.kind === 'dm' || channel.kind === 'group_dm';
  const label = channelLabel(channel, state.members, meId);
  const canPost = canPostInChannel(ws.role, channel);
  const joinable = !channel.isMember && channel.kind === 'public' && ws.role !== 'guest' && !channel.isArchived;
  const partner = channel.kind === 'dm' ? (channel.memberIds ?? []).find((u) => u !== meId) : undefined;
  const presence = partner ? cx.presence(partner, !!state.online[partner]) : null;
  const localTime = partner ? localTimeText(state.members[partner]?.timezone, now) : null;
  const members = channel.memberCount ?? memberCount;
  const subtitle = partner
    ? [presence?.bot ? 'App' : presence?.dnd ? 'Notifications paused' : presence?.active ? 'Active' : 'Away', localTime].filter(Boolean).join(' · ')
    : channel.kind === 'group_dm'
      ? `${(channel.memberIds ?? []).length} people`
      : members !== undefined
        ? `${members} ${members === 1 ? 'member' : 'members'}`
        : null;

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

  const intro = (
    <View style={{ paddingHorizontal: 16, paddingTop: 24, paddingBottom: 12, gap: 8 }}>
      {isDm ? <DmAvatar channel={channel} size={64} /> : <ChannelIcon channel={channel} size={56} strong />}
      <Text style={{ fontSize: 22, fontWeight: '900', marginTop: 4 }}>{isDm ? label : `${channel.kind === 'private' ? '' : '#'}${channel.name}`}</Text>
      <Text style={{ fontSize: 15, lineHeight: 22, color: t.muted }}>
        {isDm
          ? `This is the very beginning of your conversation with ${label}. Messages here are only visible to the people in it.`
          : channel.description || `This is the very beginning of the #${channel.name} channel.`}
      </Text>
      {!isDm && channel.isMember ? (
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
          {ws.role !== 'guest' ? <Button kind="secondary" size="sm" icon="user-plus" title="Add people" onPress={() => router.push(`/new-dm?addTo=${id}`)} /> : null}
          <Button kind="secondary" size="sm" icon="info" title="Details" onPress={() => router.push(`/channel-info/${id}`)} />
        </View>
      ) : null}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <AppHeader
        title={isDm ? label : channel.kind === 'public' && !channel.iconEmoji ? `# ${channel.name}` : channel.name}
        titleLeft={
          isDm ? (
            <DmAvatar channel={channel} size={24} ring={t.frame} />
          ) : channel.kind === 'private' || channel.iconEmoji ? (
            <ChannelIcon channel={channel} size={20} color={t.onFrame} strong />
          ) : undefined
        }
        subtitle={subtitle}
        onTitlePress={() => (partner ? router.push(`/profile/${partner}`) : router.push(`/channel-info/${id}`))}
        titleA11y={`${isDm ? label : `${channel.kind === 'private' ? 'Private channel' : 'Channel'} ${channel.name}`}${subtitle ? `, ${subtitle}` : ''}. Show details`}
        right={
          <>
            <HuddleHeaderAction channel={channel} />
            {!isDm && state.workspace ? <WorkflowShortcutsAction workspaceId={state.workspace.id} channelId={id} /> : null}
            <SummarizeAction scope={{ scope: 'channel', channelId: id }} title={`Summary of ${isDm ? label : `#${channel.name}`}`} />
            <IconButton icon="info" tone="frame" accessibilityLabel={isDm ? 'Conversation details' : 'Channel details'} onPress={() => router.push(`/channel-info/${id}`)} />
          </>
        }
      />
      <BookmarksRow channel={channel} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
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
                <ActivityIndicator style={{ margin: 12 }} color={t.accentInk} />
              ) : !list.hasMore ? (
                intro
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
            <View style={[s.banner, { borderTopColor: t.border }]}>
              <Icon name="archive" size={16} color={t.muted} />
              <Text style={{ color: t.muted, fontSize: 14, flex: 1 }}>This channel is archived. You can read it, but not post.</Text>
            </View>
          ) : joinable ? (
            <View style={[s.join, { borderTopColor: t.border, backgroundColor: t.surface }]}>
              <Text style={{ fontSize: 16, fontWeight: '900', textAlign: 'center' }}>#{channel.name}</Text>
              <Text style={{ color: t.muted, textAlign: 'center', fontSize: 14, marginBottom: 4 }}>You’re previewing this channel</Text>
              <Button title="Join channel" onPress={join} />
            </View>
          ) : !canPost ? (
            <View style={[s.banner, { borderTopColor: t.border }]}>
              <Icon name="volume-2" size={16} color={t.muted} />
              <Text style={{ color: t.muted, fontSize: 14, flex: 1 }}>Only admins can post in this channel.</Text>
            </View>
          ) : (
            <Composer
              channel={channel}
              placeholder={isDm ? `Message ${label}` : `Message #${channel.name}`}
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

const s = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 16, borderTopWidth: StyleSheet.hairlineWidth },
  join: { padding: 16, gap: 6, borderTopWidth: StyleSheet.hairlineWidth },
});
