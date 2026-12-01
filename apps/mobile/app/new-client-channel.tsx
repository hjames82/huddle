import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import { router } from 'expo-router';
import { canCreateChannel, CLIENT_EXPIRY_PRESETS, clientExpiryFromPreset, normalizeChannelName, type Channel, type ClientInviteResult } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { Avatar, Button, Chip, Empty, ErrorText, Field, Icon, Notice, Row, SearchField, SectionTitle, Text } from '../src/components/ui';
import { FormScroll } from '../src/ui/keyboard';
import { leaveModalTo, RequireWorkspace } from '../src/components/RequireWorkspace';
import { ClientInviteResultView, emailsOf, ExpiryChips } from '../src/components/ClientBits';

/**
 * clients: "New client channel" — a private client channel with teammates, and optionally the
 * client invited in the same step (company + when their access ends). Mirrors the web dialog.
 */
export default function NewClientChannelScreen() {
  return (
    <RequireWorkspace>
      <NewClientChannel />
    </RequireWorkspace>
  );
}

function NewClientChannel() {
  const t = useTheme();
  const { state, actions } = useStore();
  const ws = state.workspace!;
  const meId = state.user?.id ?? '';
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [memberIds, setMemberIds] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [emails, setEmails] = useState('');
  const [company, setCompany] = useState('');
  const [preset, setPreset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ channel: Channel; invited: ClientInviteResult | null } | null>(null);
  const normalized = normalizeChannelName(name);
  const list = emailsOf(emails);
  const canInviteNow = ws.settings.allowGuests;

  // Teammates only: clients come in through the invite (so it's audited and emailed).
  const staff = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return [];
    return Object.values(state.members)
      .filter((m) => m.role !== 'guest' && !m.deactivated && m.userId !== meId && !memberIds.includes(m.userId))
      .filter((m) => m.displayName.toLowerCase().includes(needle) || (m.email ?? '').toLowerCase().includes(needle))
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
      .slice(0, 8);
  }, [state.members, q, meId, memberIds]);

  if (ws.role === 'guest' || !canCreateChannel(ws.role, 'private', ws.settings))
    return <Empty icon="lock" title="You can’t create client channels here" body="Ask a workspace admin to create one for you." />;

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const r = await api.createClientChannel(ws.id, {
        name,
        description,
        memberIds,
        invite: list.length ? { emails: list, company: company.trim(), guestExpiresAt: clientExpiryFromPreset(CLIENT_EXPIRY_PRESETS[preset].days) } : null,
      });
      actions.dispatch({ type: 'channel', channel: r.channel });
      if (!r.invited) leaveModalTo(`/channel/${r.channel.id}`);
      else setResult(r);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const locked = !!result;
  return (
    <FormScroll style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ padding: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <View style={{ marginBottom: 14 }}>
        <Notice icon="briefcase">A private channel for working with a client. Each client sees only your team’s messages and their own company’s — never other clients.</Notice>
      </View>
      <Field
        label="Name"
        value={name}
        onChangeText={setName}
        placeholder="e.g. globex-launch"
        autoCapitalize="none"
        maxLength={80}
        editable={!locked}
        hint={normalized ? `Will be created as ${normalized}` : 'Lowercase letters, numbers, - and _'}
      />
      <Field label="Description (optional)" value={description} onChangeText={setDescription} placeholder="What’s it for?" editable={!locked} />

      <SectionTitle style={{ paddingHorizontal: 0 }}>Teammates</SectionTitle>
      {memberIds.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
          {memberIds.map((id) => (
            <Chip
              key={id}
              selected
              label={state.members[id]?.displayName ?? 'Someone'}
              onRemove={locked ? undefined : () => setMemberIds((l) => l.filter((x) => x !== id))}
              accessibilityLabel={`Remove ${state.members[id]?.displayName ?? 'teammate'}`}
            />
          ))}
        </View>
      ) : (
        <Text style={{ color: t.muted, fontSize: 13, marginBottom: 8 }}>You’re added as the channel manager. Add teammates who work with this client.</Text>
      )}
      {!locked ? <SearchField value={q} onChangeText={setQ} placeholder="Add teammates" accessibilityLabel="Add teammates" /> : null}
      {staff.map((m) => (
        <Row
          key={m.userId}
          title={m.displayName}
          subtitle={m.title || m.email}
          left={<Avatar name={m.displayName} url={m.avatarUrl} size={30} />}
          right={<Icon name="plus" size={18} color={t.accentInk} />}
          onPress={() => {
            setMemberIds((l) => [...l, m.userId]);
            setQ('');
          }}
          style={{ paddingHorizontal: 4 }}
        />
      ))}

      {canInviteNow ? (
        <>
          <SectionTitle style={{ paddingHorizontal: 0, marginTop: 8 }}>Invite clients (optional)</SectionTitle>
          <Field
            label="Email addresses"
            value={emails}
            onChangeText={setEmails}
            placeholder="jane@client.com, sam@client.com"
            autoCapitalize="none"
            keyboardType="email-address"
            multiline
            editable={!locked}
          />
          {list.length ? (
            <>
              <Field label="Client company" value={company} onChangeText={setCompany} placeholder="e.g. Globex" maxLength={80} hint="Shown as “Client · Company”" editable={!locked} />
              <ExpiryChips value={preset} onChange={setPreset} disabled={locked} />
            </>
          ) : null}
        </>
      ) : null}

      <ErrorText>{error}</ErrorText>
      {result?.invited ? <ClientInviteResultView result={result.invited} workspaceName={ws.name} /> : null}
      {result ? (
        <Button title={`Open ${result.channel.name}`} onPress={() => leaveModalTo(`/channel/${result.channel.id}`)} />
      ) : (
        <View style={{ gap: 8 }}>
          <Button title={list.length ? 'Create and invite' : 'Create client channel'} onPress={create} loading={busy} disabled={!normalized} />
          <Button kind="ghost" title="Cancel" onPress={() => (router.canGoBack() ? router.back() : router.replace('/home'))} />
        </View>
      )}
    </FormScroll>
  );
}
