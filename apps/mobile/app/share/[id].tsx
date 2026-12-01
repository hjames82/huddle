import React, { useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, View } from 'react-native';
import { Text } from '../../src/ui/Text';
import { router, useLocalSearchParams } from 'expo-router';
import { canShareInto, type Message } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { channelLabel, useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { Button, ChannelIcon, Field, Icon, Loading, SearchField } from '../../src/components/ui';
import { DmAvatar } from '../../src/components/ConversationRow';
import { MessageRefs } from '../../src/components/MessageRefs';
import { RequireWorkspace } from '../../src/components/RequireWorkspace';

/** Forward a message to a channel or DM, with an optional comment. */
export default function ShareRoute() {
  return (
    <RequireWorkspace>
      <ShareScreen />
    </RequireWorkspace>
  );
}

function ShareScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace;
  const [message, setMessage] = useState<Message | null>(null);
  const [q, setQ] = useState('');
  const [target, setTarget] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (ws) api.getMessage(ws.id, id).then((r) => setMessage(r.message)).catch((e) => Alert.alert('Message unavailable', errorMessage(e)));
  }, [ws?.id, id]); // eslint-disable-line react-hooks/exhaustive-deps

  const options = useMemo(() => {
    if (!ws) return [];
    const ql = q.trim().toLowerCase();
    return state.channels
      .filter((c) => canShareInto(ws.role, c))
      .map((c) => ({ c, label: c.kind === 'public' || c.kind === 'private' ? c.name : channelLabel(c, state.members, state.user?.id) }))
      .filter((o) => o.label.toLowerCase().includes(ql))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [state.channels, state.members, state.user?.id, ws, q]);

  if (!ws) return null;
  if (!message) return <Loading />;

  async function share() {
    if (!target || !ws) return;
    setBusy(true);
    try {
      await api.shareMessage(ws.id, id, { channelId: target, comment: comment.trim() });
      router.back();
      router.push(`/channel/${target}`);
    } catch (e) {
      Alert.alert('Could not share', errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  // Preview the message the way a share shows it.
  const preview: Message = { ...message, body: '', sharedMessageId: message.id, shared: { available: true, message: {
    id: message.id,
    channelId: message.channelId,
    channelName: state.channels.find((c) => c.id === message.channelId)?.name ?? '',
    channelKind: state.channels.find((c) => c.id === message.channelId)?.kind ?? 'public',
    userId: message.userId,
    parentId: message.parentId,
    body: message.body,
    attachmentCount: message.attachments.length,
    isShare: !!message.sharedMessageId,
    createdAt: message.createdAt,
    editedAt: message.editedAt,
  } }, unfurls: [] };

  return (
    <View style={{ flex: 1, backgroundColor: t.bg, padding: 16 }}>
      <View style={{ marginBottom: 14, padding: 12, borderRadius: 16, borderWidth: 1, borderColor: t.border }}>
        <MessageRefs message={preview} members={state.members} />
      </View>
      <SearchField placeholder="Find a channel or conversation" value={q} onChangeText={setQ} accessibilityLabel="Find a channel or conversation" style={{ marginBottom: 6 }} />
      <FlatList
        style={{ flex: 1, marginBottom: 12 }}
        data={options}
        keyExtractor={(o) => o.c.id}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => {
          const on = item.c.id === target;
          return (
            <Pressable
              onPress={() => setTarget(item.c.id)}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              style={{ paddingVertical: 11, paddingHorizontal: 12, borderRadius: 12, backgroundColor: on ? t.accentSoft : 'transparent' }}
            >
              <Text style={{ color: on ? t.accent : t.text, fontSize: 16, fontWeight: on ? '600' : '400' }}>{item.label}</Text>
            </Pressable>
          );
        }}
      />
      <Field placeholder="Add a message (optional)" value={comment} onChangeText={setComment} multiline />
      <Text style={{ color: t.muted, fontSize: 13, marginBottom: 10 }}>People who can’t see the original will see “message unavailable”.</Text>
      <Button icon="corner-up-right" title="Forward" onPress={share} disabled={!target} loading={busy} />
    </View>
  );
}
