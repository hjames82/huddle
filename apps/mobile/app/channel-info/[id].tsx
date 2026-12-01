import React, { useEffect, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { Text } from '../../src/ui/Text';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { canManageChannel, isAdmin, type Message, type NotifyLevel } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { channelLabel, useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { plainText } from '../../src/notifications';
import { Avatar, Button, ChannelIcon, Empty, Field, Loading, Row, SectionTitle, Segmented, SwitchRow } from '../../src/components/ui';
import { ChannelIntegrationsStatus } from '../../src/components/DataioBits';
import { ChannelIconPicker, type IconValue } from '../../src/components/ChannelIconPicker';
import { DmAvatar } from '../../src/components/ConversationRow';
import { RetentionRow } from '../../src/components/ControlBits';
import { ConvertButtons, memberChanTags, memberSheetActions } from '../../src/chan';
import { ActionSheet } from '../../src/ui/Sheet';
import { FormScroll } from '../../src/ui/keyboard';
import { ClientChannelSection } from '../../src/components/ClientBits';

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
  const [memberMenu, setMemberMenu] = useState<string | null>(null); // chan: manager / remove actions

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

  const memberActions = (uid: string) =>
    memberSheetActions({ wid: ws.id, role: ws.role, meId, channel }, state.members[uid], uid, {
      onChannel: (c) => actions.dispatch({ type: 'channel', channel: c }),
      onRemoved: (u) => setMemberIds((x) => x.filter((y) => y !== u)),
    });

  const saveDetails = () =>
    run(
      () => api.updateChannel(ws.id, id, manage ? { topic, description } : { topic }),
      (r) => actions.dispatch({ type: 'channel', channel: r.channel }),
    );

  const setIcon = (v: IconValue) =>
    run(
      () => api.updateChannel(ws.id, id, v),
      (r) => actions.dispatch({ type: 'channel', channel: r.channel }),
    );

  return (
    <FormScroll style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <Stack.Screen options={{ title: isDm ? 'Conversation details' : 'Channel details' }} />
      <View style={[s.hero, { borderBottomColor: t.border }]}>
        {isDm ? <DmAvatar channel={channel} size={56} /> : <ChannelIcon channel={channel} size={56} strong />}
        <Text style={{ fontSize: 22, fontWeight: '900', marginTop: 10 }} numberOfLines={2}>
          {isDm ? channelLabel(channel, state.members, meId) : `${channel.kind === 'private' ? '' : '#'}${channel.name}`}
        </Text>
        {!isDm ? (
          <Text style={{ color: t.muted, fontSize: 14, marginTop: 2 }}>
            {channel.kind === 'private' ? 'Private channel' : 'Public channel'} · {memberIds.length} {memberIds.length === 1 ? 'member' : 'members'}
          </Text>
        ) : null}
        {!isDm && channel.managerIds?.length ? (
          <Text style={{ color: t.muted, fontSize: 13, marginTop: 4, textAlign: 'center' }}>
            Managed by {channel.managerIds.map((u) => state.members[u]?.displayName ?? 'a former member').join(', ')}
          </Text>
        ) : null}
      </View>
      {canEditTopic && channel.kind !== 'dm' && channel.kind !== 'group_dm' ? (
        <>
          <SectionTitle>Icon</SectionTitle>
          <View style={{ paddingHorizontal: 16 }}>
            <ChannelIconPicker
              id={channel.id}
              kind={channel.kind}
              value={{ iconEmoji: channel.iconEmoji ?? null, iconColor: channel.iconColor ?? null }}
              onChange={setIcon}
            />
          </View>
        </>
      ) : null}
      {canEditTopic ? (
        <>
          <SectionTitle>About</SectionTitle>
          <View style={{ paddingHorizontal: 16 }}>
            <Field label="Topic" value={topic} onChangeText={setTopic} placeholder="What’s this channel about right now?" />
            {manage ? <Field label="Description" value={description} onChangeText={setDescription} multiline /> : null}
            <Button kind="secondary" title="Save details" onPress={saveDetails} disabled={topic === channel.topic && description === channel.description} />
          </View>
        </>
      ) : channel.topic || channel.description ? (
        <>
          <SectionTitle>About</SectionTitle>
          <Text style={{ paddingHorizontal: 16, fontSize: 15, lineHeight: 21 }}>{[channel.topic, channel.description].filter(Boolean).join('\n\n')}</Text>
        </>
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
        <Text style={{ color: t.muted, fontSize: 13, marginTop: 8 }}>“Default” follows your notification preferences (You → Notification preferences).</Text>
      </View>
      <SwitchRow
        icon="bell-off"
        title="Mute"
        subtitle="Hide unread badges for this conversation"
        value={!!channel.muted}
        onValueChange={(muted) => run(() => api.setChannelPrefs(ws.id, id, { muted }), (r) => r.channel && actions.dispatch({ type: 'channel', channel: r.channel }))}
      />

      {!isDm ? <ChannelIntegrationsStatus wid={ws.id} channelId={channel.id} /> : null}
      {pins.length > 0 ? <SectionTitle>Pinned</SectionTitle> : null}
      {pins.map((m) => (
        <Row key={m.id} title={state.members[m.userId]?.displayName ?? 'Someone'} subtitle={plainText(m.body, state.members)} icon="map-pin" onPress={() => router.push(`/channel/${id}?focus=${m.id}`)} />
      ))}

      <SectionTitle>{`Members (${memberIds.length})`}</SectionTitle>
      {!isDm && ws.role !== 'guest' ? (
        <Row title="Add people" icon="user-plus" iconColor={t.accentInk} onPress={() => router.push(`/new-dm?addTo=${id}`)} />
      ) : null}
      {memberIds.map((uid) => {
        const m = state.members[uid];
        const name = m?.displayName ?? 'Unknown';
        return (
          <Row
            key={uid}
            title={uid === meId ? `${name} (you)` : name}
            subtitle={[memberChanTags(m, channel), [m?.statusEmoji, m?.statusText].filter(Boolean).join(' ') || m?.title].filter(Boolean).join(' · ')}
            left={<Avatar name={name} url={m?.avatarUrl} size={32} online={!!state.online[uid]} />}
            onPress={() => router.push(`/profile/${uid}`)}
            onLongPress={memberActions(uid).length ? () => setMemberMenu(uid) : undefined}
          />
        );
      })}

      {!isDm ? <ClientChannelSection channel={channel} memberIds={memberIds} onChanged={(c) => actions.dispatch({ type: 'channel', channel: c })} /> : null}

      {isAdmin(ws.role) && !isDm ? (
        <>
          <SectionTitle>Retention</SectionTitle>
          <RetentionRow
            value={channel.retentionDays}
            workspaceDays={ws.settings.messageRetentionDays}
            onChange={(v) => run(() => api.setChannelRetention(ws.id, id, v), (r) => actions.dispatch({ type: 'channel', channel: { ...channel, retentionDays: r.channel.retentionDays } }))}
          />
        </>
      ) : null}
      <ActionSheet visible={!!memberMenu} onClose={() => setMemberMenu(null)} title={memberMenu ? state.members[memberMenu]?.displayName : undefined} actions={memberMenu ? memberActions(memberMenu) : []} />
      <View style={{ padding: 16, gap: 10 }}>
        <ConvertButtons channel={channel} onChanged={(c) => actions.dispatch({ type: 'channel', channel: c })} />
        {manage ? (
          <Button
            kind="secondary"
            icon="volume-2"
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
            icon="log-out"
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
            icon="archive"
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
    </FormScroll>
  );
}

const s = StyleSheet.create({
  hero: { alignItems: 'center', paddingHorizontal: 16, paddingTop: 20, paddingBottom: 16, borderBottomWidth: StyleSheet.hairlineWidth },
});
