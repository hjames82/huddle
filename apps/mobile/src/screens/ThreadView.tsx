import React, { useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../ui/Text';
import { router } from 'expo-router';
import { canAlsoSendToChannel, canPostInChannel, firstUnreadId, type Message } from '@huddle/shared';
import { api } from '../api';
import { channelLabel, useStore } from '../store';
import { useTheme } from '../theme';
import { useThreadState } from '../threads';
import { MessageItem } from '../components/MessageItem';
import { Composer } from '../components/Composer';
import { TypingIndicator } from '../components/TypingIndicator';
import { useMessageActions } from '../components/useMessageActions';
import { NewLine, useFocusScroll } from '../components/UnreadBits';
import { AppHeader, ChannelIcon, Empty, HeaderAction, Icon, Loading, Tile } from '../components/ui';
import { SummarizeAction } from '../components/AiSummary';
import { EphemeralNotes } from '../components/CommandBits';
import { KeyboardAvoid, SafeBottomView } from '../ui/keyboard';
import { useDetailPane } from '../layout/panes';
import { readable } from '../layout/adaptive';
import { COMPOSER_MAX_WIDTH } from '@huddle/shared';

/** A thread: the parent message, its replies and a reply composer. Full screen or in the detail pane. */
export function ThreadView({ id, focus }: { id: string; focus?: string }) {
  const t = useTheme();
  const pane = useDetailPane();
  const { state, actions } = useStore();
  const thread = state.threads[id];
  const meId = state.user?.id ?? '';
  const ws = state.workspace;
  const listRef = useRef<FlatList<Message>>(null);
  const [ts, setTs] = useThreadState(id);
  /** Where you'd read up to when you opened the thread ("New" line). */
  const [since, setSince] = useState<string | null | undefined>(undefined);
  const [alsoSend, setAlsoSend] = useState(false);
  const holdRead = useRef(false);

  useEffect(() => {
    if (ws?.id) actions.loadThread(id).catch(() => {});
    // The store reloads the open thread after a reconnect.
    actions.setActiveThread(id);
    return () => actions.setActiveThread(null);
  }, [id, actions, ws?.id]);

  const channel = thread?.parent ? state.channels.find((c) => c.id === thread.parent!.channelId) : undefined;
  const ma = useMessageActions(channel, {
    onMarkedUnread: (m) => {
      if (!m.parentId || m.alsoInChannel) return;
      holdRead.current = true;
      if (pane) (pane.back ?? pane.clear)();
      else if (router.canGoBack()) router.back();
    },
  });

  // Reading a thread counts as being in its channel (so replies don't ping you).
  useEffect(() => {
    if (!channel) return;
    actions.setActiveChannel(channel.id);
    return () => actions.setActiveChannel(null);
  }, [channel?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Remember the read position once, then keep the thread read while it's open.
  useEffect(() => {
    if (ts && since === undefined) setSince(ts.unreadCount > 0 ? ts.lastReadAt : null);
  }, [ts, since]);
  const lastReply = thread?.replies.at(-1);
  useEffect(() => {
    if (!ws || !thread?.loaded || holdRead.current) return;
    const h = setTimeout(() => {
      api
        .markThreadRead(ws.id, id)
        .then((r) => setTs(r.state))
        .catch(() => {});
    }, 400);
    return () => clearTimeout(h);
  }, [ws?.id, id, thread?.loaded, lastReply?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const items = thread?.parent ? [thread.parent, ...thread.replies] : [];
  const highlight = useFocusScroll(listRef, items, focus ?? null);

  if (!ws) return null;
  if (!thread?.parent) return <Loading />;
  if (!ws.settings.features.threads) return <Empty title="Threads are turned off in this workspace" />;
  const dividerId = firstUnreadId(thread.replies, since, meId);
  const isRoom = !!channel && channel.kind !== 'dm' && channel.kind !== 'group_dm';
  const canReply = !!channel && !!channel.isMember && canPostInChannel(ws.role, channel);
  const canAlso = canReply && canAlsoSendToChannel(ws.role, channel!);
  const alsoLabel = `Also send to ${isRoom ? `#${channel!.name}` : 'the conversation'}`;

  async function toggleFollow() {
    if (!ws || !ts) return;
    const r = await api.setFollowing(ws.id, id, !ts.following).catch(() => null);
    if (r) setTs(r.state);
  }

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <AppHeader
        back={!pane || !!pane.back}
        onBack={pane?.back ?? undefined}
        title="Thread"
        titleLeft={channel ? isRoom ? <ChannelIcon channel={channel} size={36} /> : <Tile size={36} icon="message-square" /> : undefined}
        subtitle={isRoom ? `in ${channel!.name}` : channel ? `with ${channelLabel(channel, state.members, meId)}` : null}
        onTitlePress={channel ? () => (pane ? pane.open({ kind: 'channel', id: channel.id }) : router.push(`/channel/${channel.id}`)) : undefined}
        titleA11y={`Thread in ${isRoom ? `#${channel!.name}` : 'a conversation'}. Open conversation`}
        right={
          <>
          <SummarizeAction variant="header" scope={{ scope: 'thread', threadId: id }} title="Thread summary" />
          {ts && channel?.isMember ? (
            <HeaderAction
              icon={ts.following ? 'bell' : 'bell-off'}
              title={ts.following ? 'Following' : 'Follow'}
              active={ts.following}
              accessibilityLabel={ts.following ? 'Following thread. Tap to unfollow' : 'Not following. Tap to follow'}
              onPress={toggleFollow}
            />
          ) : null}
          </>
        }
      />
      <KeyboardAvoid style={{ flex: 1 }}>
        <FlatList
          ref={listRef}
          data={items}
          keyExtractor={(m) => m.id}
          contentContainerStyle={{ paddingTop: 8, paddingBottom: 8 }}
          onScrollToIndexFailed={(info) => {
            listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
            setTimeout(() => listRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.5, animated: false }), 120);
          }}
          renderItem={({ item, index }) => (
            <View>
              {item.id === dividerId ? <NewLine /> : null}
              <View style={highlight === item.id ? { backgroundColor: t.mention } : undefined}>
                <MessageItem
                  message={item}
                  members={state.members}
                  meId={meId}
                  compact={false}
                  reactionsEnabled={ma.reactionsEnabled}
                  onLongPress={ma.open}
                  onToggleReaction={ma.toggleReaction}
                  onAddReaction={ma.react}
                />
              </View>
              {index === 0 ? (
                <View style={s.count}>
                  <Text style={{ color: t.muted, fontSize: 13 }}>
                    {thread.replies.length} {thread.replies.length === 1 ? 'reply' : 'replies'}
                  </Text>
                  <View style={{ flex: 1, height: 1, backgroundColor: t.line }} />
                </View>
              ) : null}
            </View>
          )}
        />
        <EphemeralNotes channelId={thread.parent.channelId} parentId={id} />
        <TypingIndicator channelId={thread.parent.channelId} parentId={id} />
        <SafeBottomView style={readable(COMPOSER_MAX_WIDTH)}>
          {canReply ? (
            <>
              {canAlso ? (
                <Pressable
                  onPress={() => setAlsoSend((v) => !v)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: alsoSend }}
                  style={s.also}
                >
                  <View style={[s.box, { borderColor: alsoSend ? t.accent : t.inputBorder, backgroundColor: alsoSend ? t.accent : 'transparent' }]}>
                    {alsoSend ? <Icon name="check" size={13} color={t.onAccent} /> : null}
                  </View>
                  <Text style={{ color: t.text, fontSize: 14 }}>{alsoLabel}</Text>
                </Pressable>
              ) : null}
              <Composer
                channel={channel!}
                parentId={id}
                placeholder="Reply…"
                editing={ma.editing}
                onDoneEditing={() => ma.setEditing(null)}
                alsoInChannel={alsoSend}
                onSent={() => {
                  setAlsoSend(false);
                  holdRead.current = false;
                  setSince(null);
                }}
              />
            </>
          ) : (
            <Text style={{ color: t.muted, textAlign: 'center', padding: 16, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border }}>Join the channel to reply.</Text>
          )}
        </SafeBottomView>
      </KeyboardAvoid>
      {ma.sheet}
    </View>
  );
}

const s = StyleSheet.create({
  count: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 8 },
  also: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, minHeight: 36 },
  box: { width: 20, height: 20, borderRadius: 5, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
});
