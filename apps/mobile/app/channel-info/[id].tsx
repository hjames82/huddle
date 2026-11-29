import React, { useEffect, useState } from 'react';
import { Alert, ScrollView, Switch, View } from 'react-native';
import { Text } from '../../src/ui/Text';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { canManageChannel, isAdmin, type Message, type NotifyLevel } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { channelLabel, useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { plainText } from '../../src/notifications';
import { Avatar, Button, Empty, Field, Loading, Row, SectionTitle, Segmented } from '../../src/components/ui';

export default function ChannelInfo() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const { state, actions } = useStore();
  const ws = state.workspace;
  const meId = state.user?.id ?? '';
  const channel = state.channels.find((c) => c.id === id);
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [pins, setPins] = useState<Message[]>([]);
  const [topic, setTopic] = useState(channel?.topic ?? '');
  const [description, setDescription] = useState(channel?.description ?? '');

  useEffect(() => {
    if (!ws) return;
    api.channelMembers(ws.id, id).then((r) => setMemberIds(r.userIds)).catch(() => {});
    if (ws.settings.features.pins) api.listPins(ws.id, id).then((r) => setPins(r.messages)).catch(() => {});
  }, [id, ws?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ws) return <Loading />;
  if (!channel) return <Empty title="Join the channel to see its details" />;
  const isDm = channel.kind === 'dm' || channel.kind === 'group_dm';
  const manage = canManageChannel(ws.role, meId, channel);
  const canEditTopic = !isDm && ws.role !== 'guest';

  async function run<T>(fn: () => Promise<T>, after?: (r: T) => void) {
    try {
      const r = await fn();
      after?.(r);
    } catch (e) {
      Alert.alert('Error', errorMessage(e));
    }
  }

  const saveDetails = () =>
    run(
      () => api.updateChannel(ws.id, id, manage ? { topic, description } : { topic }),
      (r) => actions.dispatch({ type: 'channel', channel: r.channel }),
    );

  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: isDm ? 'Conversation details' : `#${channel.name}` }} />
      {canEditTopic ? (
        <View style={{ padding: 16, paddingBottom: 0 }}>
          <Field label="Topic" value={topic} onChangeText={setTopic} placeholder="What’s this channel about right now?" />
          {manage ? <Field label="Description" value={description} onChangeText={setDescription} multiline /> : null}
          <Button kind="secondary" title="Save details" onPress={saveDetails} />
        </View>
      ) : null}

      <SectionTitle>Notifications</SectionTitle>
      <View style={{ paddingHorizontal: 16 }}>
        <Segmented<NotifyLevel | 'default'>
          value={channel.notify ?? 'default'}
          onChange={(notify) => run(() => api.setChannelPrefs(ws.id, id, { notify }), (r) => r.channel && actions.dispatch({ type: 'channel', channel: r.channel }))}
          options={[
            { label: 'Default', value: 'default' },
            { label: 'Everything', value: 'all' },
            { label: 'Mentions', value: 'mentions' },
            { label: 'Nothing', value: 'none' },
          ]}
        />
        <Text style={{ color: t.muted, fontSize: 12, marginTop: 6 }}>“Default” follows your notification preferences (You → Notification preferences).</Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 12 }}>
          <Text style={{ color: t.text, flex: 1, fontSize: 16 }}>Mute (hide unread badges)</Text>
          <Switch
            value={!!channel.muted}
            onValueChange={(muted) => run(() => api.setChannelPrefs(ws.id, id, { muted }), (r) => r.channel && actions.dispatch({ type: 'channel', channel: r.channel }))}
          />
        </View>
      </View>

      {pins.length > 0 ? <SectionTitle>Pinned</SectionTitle> : null}
      {pins.map((m) => (
        <Row key={m.id} title={state.members[m.userId]?.displayName ?? 'Someone'} subtitle={plainText(m.body, state.members)} left={<Text>📌</Text>} />
      ))}

      <SectionTitle>{`Members (${memberIds.length})`}</SectionTitle>
      {!isDm && ws.role !== 'guest' ? (
        <Row title="Add people" left={<Text style={{ color: t.accent, fontSize: 20, width: 30, textAlign: 'center' }}>＋</Text>} onPress={() => router.push(`/new-dm?addTo=${id}`)} />
      ) : null}
      {memberIds.map((uid) => {
        const m = state.members[uid];
        const name = m?.displayName ?? 'Unknown';
        return (
          <Row
            key={uid}
            title={uid === meId ? `${name} (you)` : name}
            subtitle={[m?.statusEmoji, m?.statusText].filter(Boolean).join(' ') || m?.title}
            left={<Avatar name={name} url={m?.avatarUrl} size={30} online={!!state.online[uid]} />}
            onPress={() => router.push(`/profile/${uid}`)}
            onLongPress={
              manage && uid !== meId && !channel.isDefault && !isDm
                ? () =>
                    Alert.alert(`Remove ${name}?`, undefined, [
                      { text: 'Cancel', style: 'cancel' },
                      { text: 'Remove', style: 'destructive', onPress: () => run(() => api.removeChannelMember(ws.id, id, uid), () => setMemberIds((x) => x.filter((y) => y !== uid))) },
                    ])
                : undefined
            }
          />
        );
      })}

      <View style={{ padding: 16, gap: 10 }}>
        {isAdmin(ws.role) && channel.kind === 'public' ? (
          <Button
            kind="secondary"
            title={channel.postingPolicy === 'admins' ? 'Let everyone post' : 'Make announcement-only (admins post)'}
            onPress={() =>
              run(() => api.updateChannel(ws.id, id, { postingPolicy: channel.postingPolicy === 'admins' ? 'everyone' : 'admins' }), (r) =>
                actions.dispatch({ type: 'channel', channel: r.channel }),
              )
            }
          />
        ) : null}
        {!isDm || channel.kind === 'group_dm' ? (
          <Button
            kind="secondary"
            title={isDm ? 'Leave conversation' : `Leave #${channel.name}`}
            onPress={() =>
              run(
                () => api.leaveChannel(ws.id, id),
                () => {
                  actions.dispatch({ type: 'channel/remove', id });
                  router.dismissAll();
                },
              )
            }
          />
        ) : null}
        {manage ? (
          <Button
            kind="danger"
            title="Archive channel"
            onPress={() =>
              Alert.alert(`Archive #${channel.name}?`, 'No one will be able to post. History stays searchable.', [
                { text: 'Cancel', style: 'cancel' },
                {
                  text: 'Archive',
                  style: 'destructive',
                  onPress: () =>
                    run(
                      () => api.archiveChannel(ws.id, id),
                      () => {
                        actions.dispatch({ type: 'channel/remove', id });
                        router.dismissAll();
                      },
                    ),
                },
              ])
            }
          />
        ) : null}
        {isDm ? <Text style={{ color: t.muted, textAlign: 'center' }}>{channelLabel(channel, state.members, meId)}</Text> : null}
      </View>
    </ScrollView>
  );
}
