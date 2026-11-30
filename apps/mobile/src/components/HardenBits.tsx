import React, { useEffect, useMemo, useState } from 'react';
import { Alert, View } from 'react-native';
import { DELETED_MESSAGE_TEXT, OWNER_ONLY_NOTE, type Channel, type Member } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useTheme } from '../theme';
import { Text } from '../ui/Text';
import { Icon } from '../ui/Icon';
import { Sheet } from '../ui/Sheet';
import { Button, Chip } from './ui';

/**
 * harden (mobile): owner-only policy markers, the "make guest" channel picker, and the
 * placeholder for a deleted message that still has replies.
 */

/** "Owners only" marker next to a setting an admin can see but not change. */
export function OwnerOnlyLabel() {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }} accessibilityLabel={OWNER_ONLY_NOTE}>
      <Icon name="lock" size={12} color={t.muted} />
      <Text style={{ color: t.muted, fontSize: 12, fontWeight: '700' }}>Owners only</Text>
    </View>
  );
}

/** Read-only wrapper: shows the control dimmed and ignores touches. */
export function OwnerLocked({ locked, children }: { locked: boolean; children: React.ReactNode }) {
  if (!locked) return <>{children}</>;
  return (
    <View pointerEvents="none" style={{ opacity: 0.5 }} accessibilityState={{ disabled: true }}>
      {children}
    </View>
  );
}

/** Banner at the top of Admin → Policies for admins (not owners). */
export function OwnerOnlyBanner() {
  const t = useTheme();
  return (
    <View style={{ margin: 16, marginBottom: 0, padding: 12, borderRadius: 12, backgroundColor: t.surface, flexDirection: 'row', gap: 10 }}>
      <Icon name="lock" size={16} color={t.muted} />
      <Text style={{ flex: 1, color: t.muted, fontSize: 13, lineHeight: 18 }}>
        Sign-in, two-factor, email domains, who sees email addresses, guest messaging and retention can only be changed by a workspace owner.
      </Text>
    </View>
  );
}

/**
 * Admin → Members → Make guest: guests only see channels they're in, so pick the ones the person
 * keeps; they leave every other public and private channel. Their channels are listed first.
 */
export function DemoteToGuestSheet({ workspaceId, member, onClose, onDone }: { workspaceId: string; member: Member | null; onClose: () => void; onDone: () => void }) {
  const t = useTheme();
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [theirs, setTheirs] = useState<Set<string>>(new Set());
  const [keep, setKeep] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!member) return;
    setKeep([]);
    setChannels(null);
    Promise.all([api.adminChannels(workspaceId), api.memberChannels(workspaceId, member.userId)]).then(
      ([c, m]) => {
        setChannels(c.channels.filter((x) => (x.kind === 'public' || x.kind === 'private') && !x.isArchived));
        setTheirs(new Set(m.channelIds));
      },
      (e) => Alert.alert('Error', errorMessage(e)),
    );
  }, [workspaceId, member]);

  const sorted = useMemo(
    () => [...(channels ?? [])].sort((a, b) => Number(theirs.has(b.id)) - Number(theirs.has(a.id)) || a.name.localeCompare(b.name)),
    [channels, theirs],
  );

  async function submit() {
    if (!member) return;
    setBusy(true);
    try {
      await api.changeMemberRole(workspaceId, member.userId, { role: 'guest', channelIds: keep });
      onDone();
      onClose();
    } catch (e) {
      Alert.alert('Could not change role', errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      visible={!!member}
      onClose={onClose}
      title={member ? `Make ${member.displayName} a guest` : undefined}
      footer={
        <View style={{ padding: 16 }}>
          <Button
            kind="danger"
            title={keep.length ? `Make guest, keep ${keep.length} channel${keep.length === 1 ? '' : 's'}` : 'Pick at least one channel'}
            disabled={!keep.length}
            loading={busy}
            onPress={submit}
          />
        </View>
      }
    >
      <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
        <Text style={{ color: t.muted, fontSize: 13, lineHeight: 18, marginBottom: 12 }}>
          Guests only see the channels they’re in. Choose what they keep — they leave every other channel. Channels they’re in now are marked.
        </Text>
        {!channels ? (
          <Text style={{ color: t.muted }}>Loading channels…</Text>
        ) : (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {sorted.map((c) => {
              const on = keep.includes(c.id);
              return (
                <Chip
                  key={c.id}
                  selected={on}
                  icon={on ? 'check' : c.kind === 'private' ? 'lock' : 'hash'}
                  label={theirs.has(c.id) ? `${c.name} · member` : c.name}
                  onPress={() => setKeep((l) => (on ? l.filter((x) => x !== c.id) : [...l, c.id]))}
                />
              );
            })}
          </View>
        )}
      </View>
    </Sheet>
  );
}

/** A deleted message kept because it has replies. */
export function DeletedMessageRow({ replyCount, onOpenThread }: { replyCount: number; onOpenThread?: () => void }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', paddingHorizontal: 16, paddingVertical: 8, gap: 10 }}>
      <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: t.surface, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="trash-2" size={16} color={t.faint} />
      </View>
      <View style={{ flex: 1, justifyContent: 'center' }}>
        <Text style={{ color: t.muted, fontStyle: 'italic' }}>{DELETED_MESSAGE_TEXT}</Text>
        {replyCount > 0 && onOpenThread ? (
          <Text onPress={onOpenThread} accessibilityRole="button" style={{ color: t.accentInk, fontWeight: '700', marginTop: 4 }}>
            {replyCount} {replyCount === 1 ? 'reply' : 'replies'}
          </Text>
        ) : null}
      </View>
    </View>
  );
}
