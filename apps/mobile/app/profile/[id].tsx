import React, { useState } from 'react';
import { clientBadge } from '@huddle/shared';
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
import { canEditProfileOf, ProfileBannerView, ProfileSections, WorkingLineView } from '../../src/components/ProfileExtras';
import { useProfileDetail } from '../../src/giphy';
import { readable } from '../../src/layout/adaptive';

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
  const profile = useProfileDetail(id);
  if (!ws) return null;
  if (!m) return <Empty icon="user-x" title="Not in this workspace" body="This person is no longer a member." />;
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
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={[{ paddingBottom: 40 }, readable()]}>
      <ProfileBannerView profile={profile} userId={m.userId} />
      <View style={{ alignItems: 'center', marginTop: -48, paddingHorizontal: 16 }}>
        <View style={{ borderRadius: 26, borderWidth: 4, borderColor: t.bg, backgroundColor: t.bg }}>
          <Avatar name={m.displayName} url={m.avatarUrl} size={96} />
        </View>
        <Text style={{ fontSize: 22, fontWeight: '900', marginTop: 14, textAlign: 'center' }}>
          {m.displayName}
          {m.pronouns ? <Text style={{ color: t.muted, fontWeight: '400', fontSize: 16 }}> ({m.pronouns})</Text> : null}
        </Text>
        {m.title ? <Text style={{ fontSize: 15, marginTop: 2 }}>{m.title}</Text> : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 }}>
          <View style={{ width: 10, height: 10, borderRadius: 5, borderWidth: 2, borderColor: online ? t.online : t.away, backgroundColor: online ? t.online : 'transparent' }} />
          <Text style={{ color: t.muted, fontSize: 14 }}>
            {online ? 'Active' : 'Away'} · {clientBadge(m) ?? ROLE_LABEL[m.role]}
          </Text>
        </View>
        <WorkingLineView member={m} profile={profile} online={online} />
        {m.statusEmoji || m.statusText ? (
          <View style={{ marginTop: 12, paddingHorizontal: 14, paddingVertical: 7, borderRadius: 16, backgroundColor: t.chip }}>
            <Text style={{ fontSize: 15 }}>{`${m.statusEmoji} ${m.statusText}`.trim()}</Text>
          </View>
        ) : null}
      </View>
      <View style={{ flexDirection: 'row', gap: 10, padding: 16 }}>
        {canStartDirectMessage(ws.role, ws.settings) && !m.deactivated ? (
          <Button icon="message-circle" title={isMe ? 'Your notes' : 'Message'} onPress={message} style={{ flex: 1 }} />
        ) : null}
        {m.email ? ( // harden: hidden when the workspace doesn't show you email addresses
        <Button
          kind="secondary"
          icon={copied ? 'check' : 'copy'}
          title={copied ? 'Copied' : 'Copy email'}
          style={{ flex: 1 }}
          onPress={async () => {
            await Clipboard.setStringAsync(m.email);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
        />
        ) : null}
      </View>
      {canEditProfileOf(ws.role, state.user?.id, m.userId) && !m.deactivated ? (
        <View style={{ paddingHorizontal: 16, marginTop: -6 }}>
          <Button kind="ghost" size="sm" icon="edit-2" title={isMe ? 'Edit profile details' : 'Edit manager, start date & fields'} onPress={() => router.push({ pathname: '/profile-details', params: isMe ? {} : { id: m.userId } })} style={{ alignSelf: 'flex-start' }} />
        </View>
      ) : null}
      <ProfileSections member={m} profile={profile} />
      <SectionTitle>Contact</SectionTitle>
      {m.timezone ? <Row title={localTimeText(m.timezone, now, !isMe) ?? ''} subtitle={m.timezone.replace(/_/g, ' ')} icon="clock" /> : null}
      {m.email ? <Row title={m.email} subtitle="Email" icon="mail" onPress={() => Linking.openURL(`mailto:${m.email}`)} /> : null}
      {m.phone ? <Row title={m.phone} subtitle="Phone" icon="phone" onPress={() => Linking.openURL(`tel:${m.phone!.replace(/[^0-9+]/g, '')}`)} /> : null}
      {theirGroups.length ? (
        <>
          <SectionTitle>Groups</SectionTitle>
          {theirGroups.map((g) => (
            <Row key={g.id} title={`@${g.handle}`} subtitle={g.name} onPress={() => router.push(`/group/${g.id}`)} icon="at-sign" chevron />
          ))}
        </>
      ) : null}
    </ScrollView>
  );
}
