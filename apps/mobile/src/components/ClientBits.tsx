import React, { useState } from 'react';
import { Alert, Share, View } from 'react-native';
import { router } from 'expo-router';
import {
  canCreateChannel,
  canInvite,
  canManageClientChannel,
  clientBadge,
  CLIENT_EXPIRY_PRESETS,
  isAdmin,
  isClientMember,
  type Channel,
  type ClientInviteResult,
  type Member,
  type Role,
  type WorkspaceSettings,
} from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { Text } from '../ui/Text';
import { Avatar, Button, Chip, ListRow, SectionHeader, SwitchRow } from '../ui/primitives';
import { useToast } from '../ui/Toast';
import type { SheetAction } from '../ui/Sheet';

/**
 * clients (mobile): shared bits for client channels — mirrors apps/web/src/components/clients.
 * Everything here only drives the UI; the server enforces who sees what.
 */

/** Workspace-menu entries: "New client channel" and "Invite a client" (staff only, guests allowed). */
export function clientMenuActions(role: Role, s: WorkspaceSettings): SheetAction[] {
  if (role === 'guest' || !s.allowGuests) return [];
  const out: SheetAction[] = [];
  if (canCreateChannel(role, 'private', s)) out.push({ label: 'New client channel', icon: 'briefcase', onPress: () => router.push('/new-client-channel') });
  if (isAdmin(role) || canInvite(role, s, 'guest')) out.push({ label: 'Invite a client', icon: 'user-plus', onPress: () => router.push('/invite-client') });
  return out;
}

export function emailsOf(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))];
}

/** "Access ends" presets as chips. */
export function ExpiryChips({ value, onChange, disabled }: { value: number; onChange: (i: number) => void; disabled?: boolean }) {
  const t = useTheme();
  return (
    <>
      <Text style={{ color: t.muted, fontSize: 13, marginTop: 4, marginBottom: 6 }}>Access ends</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 14 }} accessibilityRole="radiogroup" accessibilityLabel="Access ends">
        {CLIENT_EXPIRY_PRESETS.map((p, i) => (
          <Chip key={p.label} selected={value === i} label={p.label} onPress={disabled ? undefined : () => onChange(i)} />
        ))}
      </View>
    </>
  );
}

/** Invites sent (with share buttons for the links) and addresses skipped. */
export function ClientInviteResultView({ result, workspaceName }: { result: ClientInviteResult; workspaceName: string }) {
  const t = useTheme();
  return (
    <View style={{ marginTop: 8, marginBottom: 12, gap: 6 }} accessibilityLiveRegion="polite">
      {result.invites.length ? <Text style={{ fontSize: 14, fontWeight: '700' }}>Invites sent</Text> : null}
      {result.invites.map((i) => (
        <View key={i.inviteId} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ flex: 1, fontSize: 14 }} numberOfLines={1}>
            {i.email}
          </Text>
          <Button size="sm" kind="secondary" icon="share" title="Share link" onPress={() => void Share.share({ message: `Join ${workspaceName} on Broken: ${i.url}` }).catch(() => {})} />
        </View>
      ))}
      {result.skipped.map((s) => (
        <Text key={s.email} style={{ fontSize: 13, color: t.muted }}>
          {s.email}: {s.reason}
        </Text>
      ))}
    </View>
  );
}

/** The clients among a channel's members. */
export function clientsIn(memberIds: string[], members: Record<string, Member>): Member[] {
  return memberIds.map((id) => members[id]).filter((m): m is Member => isClientMember(m));
}

/**
 * Channel details: the "Client channel" switch, the clients in it, "Invite a client" and
 * "See as <client>". Staff only; the switch is for admins and the channel's managers.
 */
export function ClientChannelSection({ channel, memberIds, onChanged }: { channel: Channel; memberIds: string[]; onChanged: (c: Channel) => void }) {
  const t = useTheme();
  const toast = useToast();
  const { state } = useStore();
  const ws = state.workspace;
  const [busy, setBusy] = useState(false);
  if (!ws || ws.role === 'guest') return null;
  if (channel.kind !== 'public' && channel.kind !== 'private') return null;
  const can = canManageClientChannel(ws.role, state.user?.id ?? '', channel);
  // Nothing to show to someone who can't change it on a regular channel.
  if (!can && !channel.clientChannel) return null;
  const clients = clientsIn(memberIds, state.members);

  async function toggle(v: boolean) {
    if (!ws || busy) return;
    setBusy(true);
    try {
      const r = await api.setClientChannel(ws.id, channel.id, v);
      onChanged(r.channel);
      toast(v ? 'This is now a client channel' : 'No longer a client channel');
    } catch (e) {
      Alert.alert('Could not change this channel', errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SectionHeader>Clients</SectionHeader>
      <SwitchRow
        icon="briefcase"
        title="Client channel"
        subtitle="Clients see only your team and their own company."
        value={!!channel.clientChannel}
        onValueChange={(v) => void toggle(v)}
        disabled={!can || busy}
      />
      {channel.clientChannel ? (
        <>
          {can && ws.settings.allowGuests ? (
            <ListRow title="Invite a client" icon="user-plus" iconColor={t.accentInk} onPress={() => router.push(`/invite-client?channelId=${channel.id}`)} />
          ) : null}
          {clients.length === 0 ? <Text style={{ color: t.muted, fontSize: 14, paddingHorizontal: 16, paddingVertical: 8 }}>No clients in this channel yet.</Text> : null}
          {clients.map((c) => (
            <ListRow
              key={c.userId}
              title={c.displayName}
              subtitle={clientBadge(c)}
              left={<Avatar name={c.displayName} url={c.avatarUrl} size={32} />}
              accessibilityLabel={`See this channel as ${c.displayName}`}
              onPress={() => router.push(`/client-view?channel=${channel.id}&client=${c.userId}`)}
              right={
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <Text style={{ color: t.accentInk, fontSize: 14, fontWeight: '700' }}>See as</Text>
                </View>
              }
            />
          ))}
        </>
      ) : null}
    </>
  );
}
