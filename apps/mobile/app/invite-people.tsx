import React, { useState } from 'react';
import { Alert, Share, View } from 'react-native';
import { router } from 'expo-router';
import { canInvite, canRequestInvite, type Role } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { Button, Chip, Field, Notice, Segmented, Text, useToast } from '../src/components/ui';
import { GuestExpiryChooser, guestExpiryIso } from '../src/components/ControlBits';
import { FormScroll } from '../src/ui/keyboard';
import { RequireWorkspace } from '../src/components/RequireWorkspace';

/** Invite someone — or, where admins approve invites, ask an admin to. */
export default function InvitePeopleScreen() {
  return (
    <RequireWorkspace>
      <InvitePeople />
    </RequireWorkspace>
  );
}

function InvitePeople() {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const s = ws.settings;
  const toast = useToast();
  const roles = (['member', 'guest'] as Role[]).filter((r) => canInvite(ws.role, s, r) || canRequestInvite(ws.role, s, r));
  const [role, setRole] = useState<Role>(roles[0] ?? 'member');
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState('');
  const [channels, setChannels] = useState<string[]>([]);
  const [days, setDays] = useState<number | null>(s.guestExpiryDays && [7, 30, 90].includes(s.guestExpiryDays) ? s.guestExpiryDays : null);
  const [busy, setBusy] = useState(false);
  const [guestKind, setGuestKind] = useState<'multi' | 'single'>('multi'); // chan
  const asRequest = !canInvite(ws.role, s, role) && canRequestInvite(ws.role, s, role);
  const choices = state.channels.filter((c) => (c.kind === 'public' || c.kind === 'private') && !c.isArchived);

  async function go() {
    setBusy(true);
    try {
      const guestExpiresAt = role === 'guest' ? guestExpiryIso(days) : undefined;
      if (asRequest) {
        await api.createRequest(ws.id, {
          kind: 'invite',
          details: { email: email.trim(), role: role as 'member' | 'guest', channelIds: role === 'guest' ? channels : [], ...(role === 'guest' ? { guestExpiresAt } : {}) },
          reason,
        });
        toast('Request sent to your admins');
        router.back();
        return;
      }
      const r = await api.createInvite(ws.id, { email: email.trim() || undefined, role, channelIds: role === 'guest' ? channels : [], ...(role === 'guest' ? { guestExpiresAt, guestKind } : {}) });
      await Share.share({ message: `Join ${ws.name} on Broken: ${r.url}` });
      router.back();
    } catch (e) {
      Alert.alert(asRequest ? 'Could not send request' : 'Could not create invite', errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (roles.length === 0) return <Notice>Only admins can invite people to this workspace.</Notice>;
  return (
    <FormScroll style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ padding: 16, gap: 4 }} keyboardShouldPersistTaps="handled">
      <Field
        label="Email"
        value={email}
        onChangeText={setEmail}
        placeholder="name@company.com"
        autoCapitalize="none"
        keyboardType="email-address"
        hint={asRequest ? undefined : 'Leave blank to create a shareable link.'}
      />
      {roles.length > 1 ? (
        <Segmented
          value={role}
          onChange={setRole}
          options={roles.map((r) => ({ label: r === 'guest' ? 'Guest' : 'Member', value: r }))}
        />
      ) : null}
      {role === 'guest' ? (
        <View style={{ marginTop: 12, gap: 8 }}>
          {!asRequest ? (
            <Segmented
              value={guestKind}
              onChange={(k) => (setGuestKind(k), k === 'single' && setChannels((l) => l.slice(0, 1)))}
              options={[
                { label: 'Multi-channel guest', value: 'multi' },
                { label: 'Single-channel guest', value: 'single' },
              ]}
            />
          ) : null}
          {!asRequest ? <Button title="Inviting a client? Use Invite a client" kind="ghost" size="sm" onPress={() => router.replace('/invite-client')} /> : null}
          <Text style={{ color: t.muted, fontSize: 13 }}>{guestKind === 'single' && !asRequest ? 'Pick the one channel they can see:' : 'Guests can only see these channels:'}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {choices.map((c) => {
              const on = channels.includes(c.id);
              return <Chip key={c.id} selected={on} icon={on ? 'check' : c.kind === 'private' ? 'lock' : 'hash'} label={c.name} onPress={() => setChannels((l) => (guestKind === 'single' && !asRequest ? [c.id] : on ? l.filter((x) => x !== c.id) : [...l, c.id]))} />;
            })}
          </View>
          <Text style={{ color: t.muted, fontSize: 13, marginTop: 4 }}>Access ends</Text>
          <GuestExpiryChooser value={days} onChange={setDays} />
        </View>
      ) : null}
      {asRequest ? (
        <View style={{ marginTop: 12 }}>
          <Notice>An admin approves invites here. We’ll send your request, and email the invite once it’s approved.</Notice>
          <Field label="Why are you inviting them? (optional)" value={reason} onChangeText={setReason} multiline />
        </View>
      ) : null}
      <View style={{ height: 12 }} />
      <Button
        title={asRequest ? 'Send request' : email.trim() ? 'Invite & share link' : 'Create & share link'}
        onPress={go}
        loading={busy}
        disabled={(asRequest && !email.trim()) || (role === 'guest' && channels.length === 0)}
      />
    </FormScroll>
  );
}
