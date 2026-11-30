import React, { useEffect, useState } from 'react';
import { Alert, FlatList, Share, View } from 'react-native';
import { Text } from '../../src/ui/Text';
import { clientBadge } from '@huddle/shared';
import { router } from 'expo-router';
import { canChangeRole, canInvite, extendGuestExpiry, guestLabel, GUEST_EXPIRY_PRESETS, guestExpiryLabel, type Invite, type Member, type Role } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { AdminOnly } from '../../src/components/AdminOnly';
import { ActionSheet, type SheetAction } from '../../src/components/ActionSheet';
import { Avatar, Button, Chip, Field, Row, SectionTitle, Segmented } from '../../src/components/ui';
import { GuestExpiryChooser, guestExpiryIso } from '../../src/components/ControlBits';
import { DemoteToGuestSheet } from '../../src/components/HardenBits';

const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', admin: 'Admin', member: 'Member', guest: 'Guest' };

function Members() {
  const t = useTheme();
  const { state, actions } = useStore();
  const ws = state.workspace!;
  const meId = state.user?.id;
  const [members, setMembers] = useState<Member[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [target, setTarget] = useState<Member | null>(null);
  const [demoting, setDemoting] = useState<Member | null>(null); // harden: pick the channels a new guest keeps
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [guestChannels, setGuestChannels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [guestDays, setGuestDays] = useState<number | null>(() => {
    const d = ws.settings.guestExpiryDays;
    return d && (GUEST_EXPIRY_PRESETS as readonly number[]).includes(d) ? d : null;
  });

  // scale: people come in pages (bots left out by the server), more as you scroll.
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  async function load() {
    const [m, i] = await Promise.all([api.membersPage(ws.id, { limit: 50, bots: false }), api.listInvites(ws.id)]);
    setMembers(m.members);
    setCursor(m.nextCursor ?? null);
    setInvites(i.invites);
  }
  async function loadMore() {
    if (!cursor || more) return;
    setMore(true);
    try {
      const m = await api.membersPage(ws.id, { limit: 50, bots: false, cursor });
      setMembers((list) => [...list, ...m.members.filter((x) => !list.some((y) => y.userId === x.userId))]);
      setCursor(m.nextCursor ?? null);
    } catch (e) {
      Alert.alert('Error', errorMessage(e));
    } finally {
      setMore(false);
    }
  }
  useEffect(() => {
    load().catch((e) => Alert.alert('Error', errorMessage(e)));
  }, [ws.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function update(m: Member, patch: { role?: Role; deactivated?: boolean }) {
    try {
      await api.updateMember(ws.id, m.userId, patch);
      await load();
      await actions.refreshMembers();
    } catch (e) {
      Alert.alert('Error', errorMessage(e));
    }
  }

  async function setExpiry(m: Member, iso: string | null) {
    try {
      await api.setGuestExpiry(ws.id, m.userId, iso);
      await load();
      await actions.refreshMembers();
    } catch (e) {
      Alert.alert('Error', errorMessage(e));
    }
  }

  async function setGuestKind(m: Member, kind: 'multi' | 'single') {
    try {
      await api.setGuestKind(ws.id, m.userId, kind);
      await load();
      await actions.refreshMembers();
    } catch (e) {
      Alert.alert('Error', errorMessage(e));
    }
  }

  async function invite() {
    setBusy(true);
    try {
      const r = await api.createInvite(ws.id, {
        email: email.trim() || undefined,
        role,
        channelIds: role === 'guest' ? guestChannels : [],
        ...(role === 'guest' ? { guestExpiresAt: guestExpiryIso(guestDays) } : {}),
      });
      setEmail('');
      await load();
      await Share.share({ message: `Join ${ws.name} on Huddle: ${r.url}` });
    } catch (e) {
      Alert.alert('Could not create invite', errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const sheet: SheetAction[] = [];
  if (target) {
    for (const r of ['admin', 'member', 'guest', 'owner'] as Role[]) {
      if (r !== target.role && canChangeRole(ws.role, target.role, r) && (r !== 'guest' || ws.settings.allowGuests)) {
        sheet.push({
          label: `Make ${ROLE_LABEL[r].toLowerCase()}`,
          icon: 'shield',
          onPress: () => (r === 'guest' ? setTimeout(() => setDemoting(target), 300) : update(target, { role: r })),
        });
      }
    }
    if (target.role === 'guest') {
      // control: extend or end a guest's access period (extending an expired guest lets them back in)
      const exp = target.guestExpiresAt ?? null;
      for (const d of GUEST_EXPIRY_PRESETS) {
        sheet.push({ label: exp ? `Extend access by ${d} days` : `Give ${d} days of access`, icon: 'clock', onPress: () => setExpiry(target, extendGuestExpiry(exp, d)) });
      }
      if (exp) sheet.push({ label: 'Remove expiry', icon: 'x-circle', onPress: () => setExpiry(target, null) });
      // chan: single- vs multi-channel guest
      const single = target.guestKind === 'single';
      sheet.push({ label: single ? 'Make multi-channel guest' : 'Make single-channel guest', icon: 'users', onPress: () => setGuestKind(target, single ? 'multi' : 'single') });
    }
    if (canChangeRole(ws.role, target.role) && !target.deactivated && target.userId !== meId) {
      // auth: sign them out on every device (lost phone, departing employee…)
      sheet.push({
        label: 'Sign out everywhere',
        icon: 'log-out',
        onPress: () =>
          Alert.alert(`Sign ${target.displayName} out on all devices?`, 'They can sign in again right away.', [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Sign out', style: 'destructive', onPress: () => api.revokeMemberSessions(ws.id, target.userId).then(() => Alert.alert('Signed out'), (e) => Alert.alert('Error', errorMessage(e))) },
          ]),
      });
    }
    if (canChangeRole(ws.role, target.role)) {
      sheet.push(
        target.deactivated
          ? { label: 'Reactivate', icon: 'user-check', onPress: () => update(target, { deactivated: false }) }
          : {
              label: 'Deactivate',
              icon: 'user-x' as const,
              destructive: true,
              onPress: () =>
                Alert.alert(`Deactivate ${target.displayName}?`, 'They’ll be signed out of this workspace immediately. Their messages stay.', [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Deactivate', style: 'destructive', onPress: () => update(target, { deactivated: true }) },
                ]),
            },
      );
    }
  }

  const people = members.filter((m) => !m.isBot); // polish: bots (Huddlebot, apps, Workflows…) aren't people
  const inviteRoles = (['member', 'guest', 'admin'] as Role[]).filter((r) => canInvite(ws.role, ws.settings, r));
  const channelChoices = state.channels.filter((c) => c.kind === 'public' || c.kind === 'private');

  return (
    // polish: virtualized — large workspaces have hundreds of members.
    <>
    <FlatList
      style={{ flex: 1, backgroundColor: t.bg }}
      contentContainerStyle={{ paddingBottom: 40 }}
      keyboardShouldPersistTaps="handled"
      data={people}
      keyExtractor={(m) => m.userId}
      initialNumToRender={20}
      windowSize={9}
      onEndReached={() => void loadMore()}
      onEndReachedThreshold={0.5}
      renderItem={({ item: m }) => (
        <Row
          title={m.userId === meId ? `${m.displayName} (you)` : m.displayName}
          subtitle={`${clientBadge(m) ?? guestLabel(m) ?? ROLE_LABEL[m.role]}${m.deactivated ? ' · deactivated' : ''}${m.role === 'guest' && m.guestExpiresAt ? ` · ${guestExpiryLabel(m.guestExpiresAt)}` : ''} · ${m.email}`}
          left={<Avatar name={m.displayName} url={m.avatarUrl} size={36} online={m.deactivated ? undefined : !!state.online[m.userId]} />}
          chevron={m.userId !== meId}
          onPress={m.userId === meId ? undefined : () => setTarget(m)}
        />
      )}
      ListHeaderComponent={
      <>
      <View style={{ paddingHorizontal: 16 }}>
        <SectionTitle>Invite people</SectionTitle>
        {ws.settings.allowGuests ? <Button title="Invite a client" kind="secondary" size="sm" icon="briefcase" onPress={() => router.push('/invite-client')} /> : null}
        <Field value={email} onChangeText={setEmail} placeholder="Email (optional — leave blank for a shareable link)" autoCapitalize="none" keyboardType="email-address" />
        {inviteRoles.length > 1 ? (
          <Segmented value={role} onChange={setRole} options={inviteRoles.map((r) => ({ label: ROLE_LABEL[r], value: r }))} />
        ) : null}
        {role === 'guest' ? (
          <View style={{ marginTop: 10 }}>
            <Text style={{ color: t.muted, fontSize: 13, marginBottom: 8 }}>Guests can only see these channels:</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {channelChoices.map((c) => {
                const on = guestChannels.includes(c.id);
                return (
                  <Chip
                    key={c.id}
                    selected={on}
                    icon={on ? 'check' : 'hash'}
                    label={c.name}
                    onPress={() => setGuestChannels((g) => (on ? g.filter((x) => x !== c.id) : [...g, c.id]))}
                  />
                );
              })}
            </View>
            <Text style={{ color: t.muted, fontSize: 13, marginTop: 12, marginBottom: 8 }}>Access ends</Text>
            <GuestExpiryChooser value={guestDays} onChange={setGuestDays} />
          </View>
        ) : null}
        <View style={{ height: 10 }} />
        <Button title="Create & share invite link" onPress={invite} loading={busy} disabled={role === 'guest' && guestChannels.length === 0} />
      </View>

      {invites.length > 0 ? <SectionTitle>Pending invites</SectionTitle> : null}
      {invites.map((i) => (
        <Row
          key={i.id}
          title={i.email ?? 'Open invite link'}
          subtitle={`${ROLE_LABEL[i.role]} · expires ${new Date(i.expiresAt).toLocaleDateString()}`}
          icon="mail"
          right={<Button kind="ghost" size="sm" title="Revoke" onPress={() => void api.revokeInvite(ws.id, i.id).then(load).catch((e) => Alert.alert('Error', errorMessage(e)))} />}
        />
      ))}

      <SectionTitle>{`Members (${people.filter((m) => !m.deactivated).length})`}</SectionTitle>
      </>
      }
    />
      <ActionSheet visible={!!target} onClose={() => setTarget(null)} title={target?.displayName} actions={sheet} />
      <DemoteToGuestSheet
        workspaceId={ws.id}
        member={demoting}
        onClose={() => setDemoting(null)}
        onDone={() => void load().then(() => actions.refreshMembers()).catch((e) => Alert.alert('Error', errorMessage(e)))}
      />
    </>
  );
}

export default function Screen() {
  return (
    <AdminOnly>
      <Members />
    </AdminOnly>
  );
}
