import React, { useState } from 'react';
import { Alert, Share, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { CLIENT_EXPIRY_PRESETS, canCreateChannel, canManageClientChannel, clientExpiryFromPreset, type ClientInviteResult } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { Button, Chip, Field, Notice, Text } from '../src/components/ui';
import { FormScroll } from '../src/ui/keyboard';
import { RequireWorkspace } from '../src/components/RequireWorkspace';

/**
 * clients: "Invite a client" — emails, the client's company, the client channels they get and
 * when access ends. The server enforces the rest (they only ever see staff + their own company).
 */
export default function InviteClientScreen() {
  return (
    <RequireWorkspace>
      <InviteClient />
    </RequireWorkspace>
  );
}

function InviteClient() {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const params = useLocalSearchParams<{ channelId?: string }>();
  const choices = state.channels.filter((c) => c.clientChannel && !c.isArchived && canManageClientChannel(ws.role, state.user?.id ?? '', c));
  const [emails, setEmails] = useState('');
  const [company, setCompany] = useState('');
  const [channels, setChannels] = useState<string[]>(params.channelId ? [params.channelId] : choices.length === 1 ? [choices[0].id] : []);
  const [preset, setPreset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ClientInviteResult | null>(null);
  const list = [...new Set(emails.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))];

  async function go() {
    setBusy(true);
    try {
      const r = await api.inviteClients(ws.id, { emails: list, company: company.trim(), channelIds: channels, guestExpiresAt: clientExpiryFromPreset(CLIENT_EXPIRY_PRESETS[preset].days) });
      setResult(r);
      if (r.invites.length === 1) await Share.share({ message: `Join ${ws.name} on Broken: ${r.invites[0].url}` });
    } catch (e) {
      Alert.alert('Could not invite', errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (ws.role === 'guest') return <Notice>Only your team can invite clients.</Notice>;
  return (
    <FormScroll style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ padding: 16, gap: 4 }} keyboardShouldPersistTaps="handled">
      <Notice>Clients only see the client channels you pick, and only messages from your team and their own company.</Notice>
      <Field label="Email addresses" value={emails} onChangeText={setEmails} placeholder="jane@client.com, sam@client.com" autoCapitalize="none" keyboardType="email-address" multiline />
      <Field label="Client company" value={company} onChangeText={setCompany} placeholder="e.g. Globex" hint="Shown as “Client · Company”" />
      <Text style={{ color: t.muted, fontSize: 13, marginTop: 8 }}>Client channels</Text>
      {choices.length === 0 ? <Text style={{ color: t.muted, fontSize: 13 }}>No client channels you manage yet. Create one, or turn on “Client channel” in a channel’s details.</Text> : null}
      {choices.length === 0 && canCreateChannel(ws.role, 'private', ws.settings) ? <Button size="sm" kind="secondary" icon="briefcase" title="New client channel" onPress={() => router.replace('/new-client-channel')} /> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {choices.map((c) => {
          const on = channels.includes(c.id);
          return <Chip key={c.id} selected={on} icon={on ? 'check' : 'briefcase'} label={c.name} onPress={() => setChannels((l) => (on ? l.filter((x) => x !== c.id) : [...l, c.id]))} />;
        })}
      </View>
      <Text style={{ color: t.muted, fontSize: 13, marginTop: 8 }}>Access ends</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {CLIENT_EXPIRY_PRESETS.map((p, i) => (
          <Chip key={p.label} selected={preset === i} label={p.label} onPress={() => setPreset(i)} />
        ))}
      </View>
      {result ? (
        <View style={{ marginTop: 12, gap: 4 }}>
          {result.invites.map((i) => (
            <Text key={i.inviteId} style={{ fontSize: 13 }}>
              Invited {i.email}
            </Text>
          ))}
          {result.skipped.map((s) => (
            <Text key={s.email} style={{ fontSize: 13, color: t.muted }}>
              {s.email}: {s.reason}
            </Text>
          ))}
        </View>
      ) : null}
      <View style={{ height: 12 }} />
      {result ? <Button title="Done" onPress={() => router.back()} /> : <Button title={list.length > 1 ? `Invite ${list.length} clients` : 'Invite client'} onPress={go} loading={busy} disabled={!list.length || !channels.length} />}
    </FormScroll>
  );
}
