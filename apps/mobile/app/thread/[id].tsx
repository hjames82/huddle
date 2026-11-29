import React, { useEffect, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, Switch, View } from 'react-native';
import { Text } from '../../src/ui/Text';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { canAlsoSendToChannel, canPostInChannel, firstUnreadId, type Message } from '@huddle/shared';
import { api } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { useThreadState } from '../../src/threads';
import { MessageItem } from '../../src/components/MessageItem';
import { Composer } from '../../src/components/Composer';
import { TypingIndicator } from '../../src/components/TypingIndicator';
import { useMessageActions } from '../../src/components/useMessageActions';
import { NewLine, useFocusScroll } from '../../src/components/UnreadBits';
import { Empty, Loading } from '../../src/components/ui';
import { EphemeralNotes } from '../../src/components/CommandBits';

export default function ThreadScreen() {
  const { id, focus } = useLocalSearchParams<{ id: string; focus?: string }>();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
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
      <Stack.Screen
        options={{
          title: isRoom ? `Thread · #${channel!.name}` : 'Thread',
          headerRight: () =>
            ts && channel?.isMember ? (
              <Pressable onPress={toggleFollow} accessibilityRole="button" accessibilityState={{ selected: ts.following }} style={{ paddingHorizontal: 8 }}>
                <Text style={{ color: t.accent, fontWeight: '600' }}>{ts.following ? 'Following' : 'Follow'}</Text>
              </Pressable>
            ) : null,
        }}
      />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={headerHeight}>
        <FlatList
          ref={listRef}
          data={items}
          keyExtractor={(m) => m.id}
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
                />
              </View>
              {index === 0 ? (
                <Text style={{ color: t.muted, fontSize: 12, paddingHorizontal: 16, paddingVertical: 8, borderBottomWidth: 0.5, borderBottomColor: t.border }}>
                  {thread.replies.length} {thread.replies.length === 1 ? 'reply' : 'replies'}
                </Text>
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
                <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingTop: 6 }}>
                  <Switch value={alsoSend} onValueChange={setAlsoSend} accessibilityLabel={alsoLabel} />
                  <Text style={{ color: t.muted, marginLeft: 8, fontSize: 13 }}>{alsoLabel}</Text>
                </View>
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
            <Text style={{ color: t.muted, textAlign: 'center', padding: 14 }}>Join the channel to reply.</Text>
          )}
        </View>
      </KeyboardAvoidingView>
      {ma.sheet}
    </View>
  );
}
