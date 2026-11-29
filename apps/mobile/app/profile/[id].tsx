import React, { useState } from 'react';
import { Alert, Linking, ScrollView, View } from 'react-native';
import { Text } from '../../src/ui/Text';
import { router, useLocalSearchParams } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { canStartDirectMessage } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { useStore } from '../../src/store';
import { usePeople } from '../../src/people';
import { useTheme } from '../../src/theme';
import { Avatar, Button, Empty, Row, SectionTitle } from '../../src/components/ui';
import { localTimeText, useNow } from '../../src/components/PeopleUI';

const ROLE_LABEL = { owner: 'Workspace owner', admin: 'Workspace admin', member: 'Member', guest: 'Guest' } as const;

/** Full profile: photo, name, pronouns, title, status, role, local time, contact, groups. */
export default function ProfileScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const { state } = useStore();
  const { groups } = usePeople();
  const now = useNow();
  const [copied, setCopied] = useState(false);
  const ws = state.workspace;
  const m = state.members[id];
  if (!ws) return null;
  if (!m) return <Empty title="Not in this workspace" body="This person is no longer a member." />;
  const isMe = m.userId === state.user?.id;
  const online = !!state.online[m.userId];
  const theirGroups = groups.filter((g) => g.memberIds.includes(m.userId));

  async function message() {
    try {
      const { channel } = await api.openDm(ws!.id, [m.userId]);
      router.replace(`/channel/${channel.id}`);
    } catch (e) {
      Alert.alert('Could not open a conversation', errorMessage(e));
    }
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ paddingBottom: 40 }}>
      <View style={{ alignItems: 'center', paddingTop: 24, paddingHorizontal: 16 }}>
        <Avatar name={m.displayName} url={m.avatarUrl} size={96} online={online} />
        <Text style={{ color: t.text, fontSize: 22, fontWeight: '700', marginTop: 12, textAlign: 'center' }}>
          {m.displayName}
          {m.pronouns ? <Text style={{ color: t.muted, fontWeight: '400', fontSize: 16 }}> ({m.pronouns})</Text> : null}
        </Text>
        {m.title ? <Text style={{ color: t.text, marginTop: 2 }}>{m.title}</Text> : null}
        <Text style={{ color: t.muted, fontSize: 13, marginTop: 4 }}>
          {online ? 'Active' : 'Away'} · {ROLE_LABEL[m.role]}
        </Text>
        {m.statusEmoji || m.statusText ? (
          <View style={{ marginTop: 10, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, backgroundColor: t.surface }}>
            <Text style={{ color: t.text }}>{`${m.statusEmoji} ${m.statusText}`.trim()}</Text>
          </View>
        ) : null}
      </View>
      <View style={{ flexDirection: 'row', gap: 10, padding: 16 }}>
        {canStartDirectMessage(ws.role, ws.settings) && !m.deactivated ? (
          <Button title={isMe ? 'Your notes' : 'Message'} onPress={message} style={{ flex: 1 }} />
        ) : null}
        <Button
          kind="secondary"
          title={copied ? 'Copied ✓' : 'Copy email'}
          style={{ flex: 1 }}
          onPress={async () => {
            await Clipboard.setStringAsync(m.email);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        />
      </View>
      <SectionTitle>Details</SectionTitle>
      {m.timezone ? <Row title={localTimeText(m.timezone, now, !isMe) ?? ''} subtitle={m.timezone.replace(/_/g, ' ')} left={<Text style={{ fontSize: 18 }}>🕒</Text>} /> : null}
      <Row title={m.email} subtitle="Email" left={<Text style={{ fontSize: 18 }}>✉️</Text>} onPress={() => Linking.openURL(`mailto:${m.email}`)} />
      {m.phone ? <Row title={m.phone} subtitle="Phone" left={<Text style={{ fontSize: 18 }}>📞</Text>} onPress={() => Linking.openURL(`tel:${m.phone!.replace(/[^0-9+]/g, '')}`)} /> : null}
      {theirGroups.length ? (
        <>
          <SectionTitle>Groups</SectionTitle>
          {theirGroups.map((g) => (
            <Row key={g.id} title={`@${g.handle}`} subtitle={g.name} onPress={() => router.push(`/group/${g.id}`)} right={<Text style={{ color: t.muted }}>›</Text>} />
          ))}
        </>
      ) : null}
    </ScrollView>
  );
}
