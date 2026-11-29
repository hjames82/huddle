import React, { useEffect } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Text, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { canPostInChannel } from '@huddle/shared';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { MessageItem } from '../../src/components/MessageItem';
import { Composer } from '../../src/components/Composer';
import { TypingIndicator } from '../../src/components/TypingIndicator';
import { useMessageActions } from '../../src/components/useMessageActions';
import { Empty, Loading } from '../../src/components/ui';
import { EphemeralNotes } from '../../src/components/CommandBits';

export default function ThreadScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const headerHeight = useHeaderHeight();
  const { state, actions } = useStore();
  const thread = state.threads[id];
  const meId = state.user?.id ?? '';
  const ws = state.workspace;

  useEffect(() => {
    actions.loadThread(id).catch(() => {});
  }, [id, actions]);

  const channel = thread?.parent ? state.channels.find((c) => c.id === thread.parent!.channelId) : undefined;
  const ma = useMessageActions(channel, {});

  // Reading a thread counts as being in its channel (so replies don't ping you).
  useEffect(() => {
    if (!channel) return;
    actions.setActiveChannel(channel.id);
    return () => actions.setActiveChannel(null);
  }, [channel?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ws) return null;
  if (!thread?.parent) return <Loading />;
  if (!ws.settings.features.threads) return <Empty title="Threads are turned off in this workspace" />;
  const items = [thread.parent, ...thread.replies];

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Stack.Screen options={{ title: channel && channel.kind !== 'dm' && channel.kind !== 'group_dm' ? `Thread · #${channel.name}` : 'Thread' }} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={headerHeight}>
        <FlatList
          data={items}
          keyExtractor={(m) => m.id}
          renderItem={({ item, index }) => (
            <View>
              <MessageItem
                message={item}
                members={state.members}
                meId={meId}
                compact={false}
                reactionsEnabled={ma.reactionsEnabled}
                onLongPress={ma.open}
                onToggleReaction={ma.toggleReaction}
              />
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
          {channel && channel.isMember && canPostInChannel(ws.role, channel) ? (
            <Composer channel={channel} parentId={id} placeholder="Reply…" editing={ma.editing} onDoneEditing={() => ma.setEditing(null)} />
          ) : (
            <Text style={{ color: t.muted, textAlign: 'center', padding: 14 }}>Join the channel to reply.</Text>
          )}
        </View>
      </KeyboardAvoidingView>
      {ma.sheet}
    </View>
  );
}
