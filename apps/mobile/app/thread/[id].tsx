import React, { useEffect, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../../src/ui/Text';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { canAlsoSendToChannel, canPostInChannel, firstUnreadId, type Message } from '@huddle/shared';
import { api } from '../../src/api';
import { channelLabel, useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { useThreadState } from '../../src/threads';
import { MessageItem } from '../../src/components/MessageItem';
import { Composer } from '../../src/components/Composer';
import { TypingIndicator } from '../../src/components/TypingIndicator';
import { useMessageActions } from '../../src/components/useMessageActions';
import { NewLine, useFocusScroll } from '../../src/components/UnreadBits';
import { AppHeader, ChannelIcon, Empty, Icon, IconButton, Loading, Tile } from '../../src/components/ui';
import { SummarizeAction } from '../../src/components/AiSummary';
import { EphemeralNotes } from '../../src/components/CommandBits';

export default function ThreadScreen() {
  const { id, focus } = useLocalSearchParams<{ id: string; focus?: string }>();
  const t = useTheme();
  const insets = useSafeAreaInsets();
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
      if (router.canGoBack()) router.back();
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
        title="Thread"
        titleLeft={channel ? isRoom ? <ChannelIcon channel={channel} size={36} /> : <Tile size={36} icon="message-square" /> : undefined}
        subtitle={isRoom ? `in ${channel!.name}` : channel ? `with ${channelLabel(channel, state.members, meId)}` : null}
        onTitlePress={channel ? () => router.push(`/channel/${channel.id}`) : undefined}
        titleA11y={`Thread in ${isRoom ? `#${channel!.name}` : 'a conversation'}. Open conversation`}
        right={
          <>
          <SummarizeAction scope={{ scope: 'thread', threadId: id }} title="Thread summary" />
          {ts && channel?.isMember ? (
            <IconButton
              icon={ts.following ? 'bell' : 'bell-off'}
              tone="frame"
              selected={false}
              accessibilityLabel={ts.following ? 'Following thread. Tap to unfollow' : 'Not following. Tap to follow'}
              onPress={toggleFollow}
            />
          ) : null}
          </>
        }
      />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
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
        <View style={{ paddingBottom: Math.max(insets.bottom, 4) }}>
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
        </View>
      </KeyboardAvoidingView>
      {ma.sheet}
    </View>
  );
}

const s = StyleSheet.create({
  count: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 8 },
  also: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, minHeight: 36 },
  box: { width: 20, height: 20, borderRadius: 5, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
});
