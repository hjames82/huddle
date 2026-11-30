import React, { useEffect, useState } from 'react';
import { Alert, Pressable, View } from 'react-native';
import {
  canAssignManagers,
  canConvertChannel,
  canManageChannel,
  canViewEditHistory,
  guestLabel,
  INTENT_INFO,
  INTENT_KINDS,
  isManagerOf,
  type Channel,
  type EditHistory,
  type IntentKind,
  type Member,
  type Message,
} from '@huddle/shared';
import { api, errorMessage } from './api';
import { useStore } from './store';
import { useTheme } from './theme';
import { relative } from './time';
import { Text } from './ui/Text';
import { ActionSheet, Sheet, type SheetAction } from './ui/Sheet';
import { Avatar, Button, TextField } from './ui/primitives';
import { MessageBody } from './components/MessageBody';
import { afterSheet } from './components/CommandBits';

/**
 * chan (mobile): channel managers, converting channels, guest types, edit history and re-tagging.
 */

// ---------------------------------------------------------------- edit history

/** "(edited)": tappable when you may see the history. */
export function EditedLabel({ m }: { m: Message }) {
  const t = useTheme();
  const { state } = useStore();
  const [open, setOpen] = useState(false);
  const ws = state.workspace;
  if (!m.editedAt) return null;
  const can = !!ws && canViewEditHistory(ws.role, state.user?.id ?? '', m, ws.settings);
  if (!can) return <Text style={{ color: t.muted, fontSize: 12 }}>(edited)</Text>;
  return (
    <>
      <Pressable onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel="Edited. View edit history" hitSlop={8}>
        <Text style={{ color: t.muted, fontSize: 12, textDecorationLine: 'underline' }}>(edited)</Text>
      </Pressable>
      <EditHistorySheet messageId={open ? m.id : null} onClose={() => setOpen(false)} />
    </>
  );
}

export function EditHistorySheet({ messageId, onClose }: { messageId: string | null; onClose: () => void }) {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace;
  const [h, setH] = useState<EditHistory | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setH(null);
    setErr(null);
    if (!ws || !messageId) return;
    api.messageHistory(ws.id, messageId).then(setH, (e) => setErr(errorMessage(e)));
  }, [ws?.id, messageId]); // eslint-disable-line react-hooks/exhaustive-deps
  const author = h ? state.members[h.authorId] : undefined;
  const versions = h ? [...h.versions].reverse() : [];
  return (
    <Sheet visible={!!messageId} onClose={onClose} title="Edit history">
      <View style={{ paddingHorizontal: 16, gap: 10, paddingBottom: 12 }}>
        {err ? <Text style={{ color: t.danger }}>{err}</Text> : null}
        {!h && !err ? <Text style={{ color: t.muted }}>Loading…</Text> : null}
        {versions.map((v, i) => (
          <View
            key={`${v.versionAt}-${i}`}
            style={{ borderWidth: 1, borderColor: i === 0 ? t.accent : t.border, borderRadius: 10, padding: 12, backgroundColor: i === 0 ? t.surface : t.bg }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <Avatar name={author?.displayName ?? '?'} url={author?.avatarUrl} size={20} />
              <Text style={{ fontWeight: '800' }}>{i === 0 ? 'Current' : i === versions.length - 1 ? 'Original' : `Edit ${versions.length - 1 - i}`}</Text>
              <Text style={{ color: t.muted, fontSize: 12 }}>{relative(v.versionAt)}</Text>
            </View>
            {v.body ? <MessageBody body={v.body} members={state.members} meId={state.user?.id ?? ''} workspaceId={ws?.id ?? ''} /> : <Text style={{ color: t.muted }}>(no text)</Text>}
          </View>
        ))}
        <Text style={{ color: t.muted, fontSize: 12 }}>Earlier versions follow your workspace’s message retention.</Text>
      </View>
    </Sheet>
  );
}

// ---------------------------------------------------------------- message sheet extras

/** Extra long-press actions: "View edit history" and "Change tag" (author), with their own sheets. */
export function useChanMessageActions(onChanged: (m: Message) => void) {
  const { state } = useStore();
  const ws = state.workspace;
  const meId = state.user?.id ?? '';
  const [history, setHistory] = useState<string | null>(null);
  const [retag, setRetag] = useState<Message | null>(null);

  function actionsFor(m: Message, member: boolean): SheetAction[] {
    if (!ws) return [];
    const out: SheetAction[] = [];
    if (canViewEditHistory(ws.role, meId, m, ws.settings)) out.push({ label: 'View edit history', icon: 'clock', onPress: () => afterSheet(() => setHistory(m.id)) });
    if (member && m.userId === meId && !m.deleted && !m.app) out.push({ label: m.intent ? 'Change tag' : 'Add a tag', icon: 'flag', onPress: () => afterSheet(() => setRetag(m)) });
    return out;
  }

  async function setIntent(m: Message, kind: IntentKind | null) {
    if (!ws) return;
    try {
      const keep = kind && kind !== 'fyi' && m.intent && m.intent.kind !== 'fyi' ? m.intent.targets.map((x) => x.userId) : undefined;
      const r = await api.setIntent(ws.id, m.id, { intent: kind, ...(keep?.length ? { assigneeIds: keep } : {}), ...(kind && m.intent?.dueAt ? { dueAt: m.intent.dueAt } : {}) });
      onChanged(r.message);
    } catch (e) {
      Alert.alert('Could not change the tag', errorMessage(e));
    }
  }

  const sheets = (
    <>
      <EditHistorySheet messageId={history} onClose={() => setHistory(null)} />
      <ActionSheet
        visible={!!retag}
        onClose={() => setRetag(null)}
        title="Tag this message"
        actions={[
          ...INTENT_KINDS.map((k) => ({ label: INTENT_INFO[k].label, checked: retag?.intent?.kind === k, icon: 'flag' as const, onPress: () => retag && void setIntent(retag, k) })),
          ...(retag?.intent ? [{ label: 'Remove tag', icon: 'x' as const, destructive: true, onPress: () => retag && void setIntent(retag, null) }] : []),
        ]}
      />
    </>
  );
  return { actionsFor, sheets };
}

// ---------------------------------------------------------------- members

/** "Channel Manager · Single-channel guest" for a channel's member list. */
export function memberChanTags(m: Member | undefined, channel: Channel): string {
  if (!m) return '';
  const tags: string[] = [];
  if ((channel.kind === 'public' || channel.kind === 'private') && m.role !== 'guest' && isManagerOf(m.userId, channel)) tags.push('Channel Manager');
  const g = guestLabel(m);
  if (g) tags.push(g);
  else if (m.role === 'admin' || m.role === 'owner') tags.push(m.role === 'owner' ? 'Owner' : 'Admin');
  return tags.join(' · ');
}

/** Long-press actions for a channel member: make / remove manager, remove from channel. */
export function memberSheetActions(
  ctx: { wid: string; role: Member['role']; meId: string; channel: Channel },
  m: Member | undefined,
  uid: string,
  done: { onChannel: (c: Channel) => void; onRemoved: (uid: string) => void },
): SheetAction[] {
  const { wid, role, meId, channel } = ctx;
  if (channel.kind !== 'public' && channel.kind !== 'private') return [];
  const out: SheetAction[] = [];
  const manager = isManagerOf(uid, channel);
  const name = m?.displayName ?? 'this person';
  if (canAssignManagers(role, meId, channel) && m && m.role !== 'guest' && !m.deactivated) {
    out.push({
      label: manager ? 'Remove as channel manager' : 'Make channel manager',
      icon: 'shield',
      onPress: () =>
        void api.setChannelManager(wid, channel.id, uid, !manager).then(
          (r) => done.onChannel({ ...channel, managerIds: r.channel.managerIds }),
          (e) => Alert.alert('Error', errorMessage(e)),
        ),
    });
  }
  if (canManageChannel(role, meId, channel) && uid !== meId && !channel.isDefault) {
    out.push({
      label: `Remove from #${channel.name}`,
      icon: 'user-minus',
      destructive: true,
      onPress: () =>
        Alert.alert(`Remove ${name}?`, undefined, [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Remove', style: 'destructive', onPress: () => void api.removeChannelMember(wid, channel.id, uid).then(() => done.onRemoved(uid), (e) => Alert.alert('Error', errorMessage(e))) },
        ]),
    });
  }
  return out;
}

// ---------------------------------------------------------------- convert

/** Channel details buttons: make private / public, or turn a group DM into a private channel. */
export function ConvertButtons({ channel, onChanged }: { channel: Channel; onChanged: (c: Channel) => void }) {
  const { state } = useStore();
  const t = useTheme();
  const ws = state.workspace;
  const meId = state.user?.id ?? '';
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  if (!ws || !channel.isMember) return null;
  if (channel.kind === 'group_dm') {
    if (!canConvertChannel(ws.role, meId, channel, 'private', ws.settings)) return null;
    return (
      <>
        <Button kind="secondary" icon="lock" title="Convert to a private channel" onPress={() => setNaming(true)} />
        <Sheet visible={naming} onClose={() => setNaming(false)} title="Convert to a private channel">
          <View style={{ paddingHorizontal: 16, gap: 10, paddingBottom: 16 }}>
            <Text style={{ color: t.muted }}>Everyone here becomes a member and keeps the full history. You’ll manage the new channel.</Text>
            <TextField label="Channel name" value={name} onChangeText={setName} placeholder="e.g. launch-team" autoCapitalize="none" />
            <Button
              title="Convert"
              loading={busy}
              disabled={!name.trim()}
              onPress={async () => {
                setBusy(true);
                try {
                  const r = await api.convertChannel(ws.id, channel.id, 'private', name);
                  onChanged(r.channel);
                  setNaming(false);
                } catch (e) {
                  Alert.alert('Could not convert', errorMessage(e));
                } finally {
                  setBusy(false);
                }
              }}
            />
          </View>
        </Sheet>
      </>
    );
  }
  if (channel.kind !== 'public' && channel.kind !== 'private') return null;
  const to = channel.kind === 'public' ? 'private' : 'public';
  if (!canConvertChannel(ws.role, meId, channel, to, ws.settings)) return null;
  return (
    <Button
      kind="secondary"
      icon={to === 'private' ? 'lock' : 'hash'}
      title={to === 'private' ? 'Change to a private channel' : 'Change to a public channel'}
      onPress={() =>
        Alert.alert(
          `Make #${channel.name} ${to}?`,
          to === 'private'
            ? 'People who aren’t in the channel lose access right away. Only an admin can make it public again.'
            : 'Everything posted here becomes visible to the whole workspace.',
          [
            { text: 'Cancel', style: 'cancel' },
            {
              text: `Make ${to}`,
              style: to === 'public' ? 'destructive' : 'default',
              onPress: () => void api.convertChannel(ws.id, channel.id, to).then((r) => onChanged(r.channel), (e) => Alert.alert('Could not convert', errorMessage(e))),
            },
          ],
        )
      }
    />
  );
}

// ---------------------------------------------------------------- shared messages

/** A message's text for one-line previews: its own body, or the shared original's (when visible). */
export function previewBody(m: Message): string {
  if (m.body) return m.body;
  if (m.sharedMessageId) return m.shared?.available ? m.shared.message.body : '';
  return '';
}
