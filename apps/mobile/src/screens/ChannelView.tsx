import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, StyleSheet, View } from 'react-native';
import { Text } from '../ui/Text';
import { router, useFocusEffect } from 'expo-router';
import { canPostInChannel, firstUnreadId, type Channel, type Message } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { channelLabel, useStore } from '../store';
import { useTheme } from '../theme';
import { dayOf } from '../time';
import { MessageItem } from '../components/MessageItem';
import { Composer } from '../components/Composer';
import { TypingIndicator } from '../components/TypingIndicator';
import { useMessageActions } from '../components/useMessageActions';
import { WorkflowShortcutsAction } from '../workflows';
import { AppHeader, Button, ChannelIcon, HeaderAction, Icon, Loading } from '../components/ui';
import { SummarizeAction } from '../components/AiSummary';
import { DmAvatar } from '../components/ConversationRow';
import { useCommands } from '../commands';
import { DayDivider, NewLine, UnreadBar, JumpPill, useFocusScroll } from '../components/UnreadBits';
import { EphemeralNotes } from '../components/CommandBits';
import { localTimeText, useNow } from '../components/PeopleUI';
import { HuddleHeaderAction } from '../huddles/ui';
import { BookmarksRow } from '../collab';
import { KeyboardAvoid, SafeBottomView } from '../ui/keyboard';
import { useDetailPane, useOpenDetail } from '../layout/panes';
import { readable } from '../layout/adaptive';
import { COMPOSER_MAX_WIDTH } from '@huddle/shared';

const GROUP_MS = 5 * 60 * 1000;

/**
 * A conversation: header, message list and composer. Shown as the /channel/[id] screen, or in the
 * detail pane beside the conversation list on wide windows (then `useDetailPane()` is set and
 * navigation inside it — threads, leaving, marking unread — acts on the pane).
 */
export function ChannelView({ id, focus, onClearFocus }: { id: string; focus?: string; onClearFocus?: () => void }) {
  const t = useTheme();
  const pane = useDetailPane();
  const openDetail = useOpenDetail();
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
    onReply: (m) => openDetail({ kind: 'thread', id: m.id }),
    // Like other chat apps: marking unread takes you back to the list, leaving the channel unread.
    onMarkedUnread: (m) => {
      if (m.parentId && !m.alsoInChannel) return;
      if (pane) pane.clear();
      else if (router.canGoBack()) router.back();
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
          <View style={highlight === item.id ? { backgroundColor: t.accentSoft } : undefined}>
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
            onOpenThread={(m) => openDetail({ kind: 'thread', id: m.id })}
            />
          </View>
        </View>
      );
    },
    [data, state.members, meId, t.accentSoft, ma.reactionsEnabled, ma.open, ma.react, ma.toggleReaction, dividerId, highlight, openDetail],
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
      : [channel.topic || null, members !== undefined ? `${members} ${members === 1 ? 'person' : 'people'}` : null].filter(Boolean).join(' · ') || null;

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
      {isDm ? <DmAvatar channel={channel} size={64} /> : <ChannelIcon channel={channel} size={60} />}
      <Text style={{ fontSize: 24, fontWeight: '800', marginTop: 6, letterSpacing: -0.4 }}>{isDm ? label : channel.name}</Text>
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
        back={!pane || !!pane.back}
        onBack={pane?.back ?? undefined}
        title={isDm ? label : channel.name}
        titleLeft={isDm ? <DmAvatar channel={channel} size={36} /> : <ChannelIcon channel={channel} size={36} />}
        subtitle={subtitle}
        onTitlePress={() => (partner ? router.push(`/profile/${partner}`) : router.push(`/channel-info/${id}`))}
        titleA11y={`${isDm ? label : `${channel.kind === 'private' ? 'Private channel' : 'Channel'} ${channel.name}`}${subtitle ? `, ${subtitle}` : ''}. Show details`}
        right={<HeaderAction icon="info" title="Details" accessibilityLabel={isDm ? 'Conversation details' : 'Channel details'} onPress={() => router.push(`/channel-info/${id}`)} />}
      />
      <BookmarksRow
        channel={channel}
        leading={
          <>
            <HuddleHeaderAction channel={channel} variant="pill" />
            <SummarizeAction variant="pill" scope={{ scope: 'channel', channelId: id }} title={`Summary of ${isDm ? label : `#${channel.name}`}`} />
            {!isDm && state.workspace ? <WorkflowShortcutsAction variant="pill" workspaceId={state.workspace.id} channelId={id} /> : null}
          </>
        }
      />
      <KeyboardAvoid style={{ flex: 1 }}>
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
            onPress={() => (pane ? pane.updateTop({ focus: undefined }) : onClearFocus?.())}
          />
        ) : null}
        <EphemeralNotes channelId={id} />
        <TypingIndicator channelId={id} />
        <SafeBottomView style={readable(COMPOSER_MAX_WIDTH)}>
          {channel.isArchived ? (
            <View style={[s.banner, { borderColor: t.line, backgroundColor: t.surface }]}>
              <Icon name="archive" size={16} color={t.muted} />
              <Text style={{ color: t.muted, fontSize: 14, flex: 1 }}>This channel is archived. You can read it, but not post.</Text>
            </View>
          ) : joinable ? (
            <View style={[s.join, { borderColor: t.line, backgroundColor: t.surface }]}>
              <Text style={{ fontSize: 16, fontWeight: '800', textAlign: 'center' }}>{channel.name}</Text>
              <Text style={{ color: t.muted, textAlign: 'center', fontSize: 14, marginBottom: 4 }}>You’re previewing this channel</Text>
              <Button title="Join channel" onPress={join} />
            </View>
          ) : !canPost ? (
            <View style={[s.banner, { borderColor: t.line, backgroundColor: t.surface }]}>
              <Icon name="volume-2" size={16} color={t.muted} />
              <Text style={{ color: t.muted, fontSize: 14, flex: 1 }}>Only admins can post in this channel.</Text>
            </View>
          ) : (
            <Composer
              channel={channel}
              placeholder={isDm ? `Write to ${label}…` : `Write to ${channel.name}…`}
              editing={ma.editing && !ma.editing.parentId ? ma.editing : null}
              onDoneEditing={() => ma.setEditing(null)}
              onLeft={() => {
                actions.dispatch({ type: 'channel/remove', id });
                if (pane) pane.clear();
                else router.back();
              }}
            />
          )}
        </SafeBottomView>
      </KeyboardAvoid>
      {ma.sheet}
    </View>
  );
}

const s = StyleSheet.create({
  banner: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 14, margin: 12, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth },
  join: { padding: 16, gap: 6, margin: 12, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth },
});
