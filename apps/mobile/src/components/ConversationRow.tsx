import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import type { Channel } from '@huddle/shared';
import { channelLabel, useStore } from '../store';
import { draftKey, useCommands } from '../commands';
import { useTheme } from '../theme';
import { Text } from '../ui/Text';
import { Icon } from '../ui/Icon';
import { ChannelIcon } from '../ui/ChannelIcon';
import { Avatar, Badge } from '../ui/primitives';
import { HuddleRowBadge } from '../huddles/ui';

export const isDmChannel = (c: Pick<Channel, 'kind'>) => c.kind === 'dm' || c.kind === 'group_dm';

/** The other person in a 1:1 DM. */
export function dmPartner(c: Channel, meId?: string) {
  return c.kind === 'dm' ? (c.memberIds ?? []).find((id) => id !== meId) ?? meId : undefined;
}

/** Avatar for a DM (the other person, with presence) or a group DM (stacked initials). */
export function DmAvatar({ channel: c, size = 28, ring }: { channel: Channel; size?: number; ring?: string }) {
  const { state } = useStore();
  const cx = useCommands();
  const meId = state.user?.id;
  const label = channelLabel(c, state.members, meId);
  if (c.kind === 'group_dm') {
    const others = (c.memberIds ?? []).filter((id) => id !== meId);
    const count = others.length;
    return (
      <View style={{ width: size, height: size }}>
        <Avatar name={state.members[others[0] ?? '']?.displayName ?? label} url={state.members[others[0] ?? '']?.avatarUrl} size={Math.round(size * 0.78)} />
        <View style={{ position: 'absolute', right: 0, bottom: 0 }}>
          <CountSquare n={count} size={Math.round(size * 0.6)} ring={ring} />
        </View>
      </View>
    );
  }
  const other = dmPartner(c, meId);
  const p = other ? cx.presence(other, !!state.online[other]) : null;
  return <Avatar name={label} size={size} url={other ? state.members[other]?.avatarUrl : undefined} online={p && !p.bot ? p.active : undefined} dnd={p?.dnd} ring={ring} />;
}

function CountSquare({ n, size, ring }: { n: number; size: number; ring?: string }) {
  const t = useTheme();
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.25),
        backgroundColor: t.muted,
        borderWidth: 2,
        borderColor: ring ?? t.bg,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text style={{ color: '#FFFFFF', fontSize: Math.round(size * 0.5), fontWeight: '900' }}>{n}</Text>
    </View>
  );
}

/**
 * One conversation in the Home list: channel icon (emoji square or #) or DM avatar, name in
 * bold when unread, a red mention pill, and draft / muted markers.
 */
export function ConversationRow({ channel: c, onPress, onLongPress }: { channel: Channel; onPress: () => void; onLongPress?: () => void }) {
  const t = useTheme();
  const { state } = useStore();
  const cx = useCommands();
  const meId = state.user?.id;
  const dm = isDmChannel(c);
  const unread = !c.muted && ((c.unreadCount ?? 0) > 0 || (c.mentionCount ?? 0) > 0);
  const mentions = c.muted ? 0 : dm ? Math.max(c.mentionCount ?? 0, c.unreadCount ?? 0) : (c.mentionCount ?? 0);
  const label = channelLabel(c, state.members, meId);
  const hasDraft = cx.drafts.has(draftKey(c.id));
  const a11y = `${dm ? 'Direct message with ' : c.kind === 'private' ? 'Private channel ' : 'Channel '}${label}${
    mentions ? `, ${mentions} ${dm ? 'unread' : mentions === 1 ? 'mention' : 'mentions'}` : unread ? ', unread' : ''
  }${c.muted ? ', muted' : ''}${hasDraft ? ', draft' : ''}`;
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={350}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityHint={onLongPress ? 'Long-press for options' : undefined}
      style={({ pressed }) => [s.row, { minHeight: dm ? t.rowHeight + 4 : t.rowHeight }, pressed && { backgroundColor: t.surface }]}
    >
      <View style={[s.lead, { width: dm ? 28 : 22 }]}>{dm ? <DmAvatar channel={c} size={28} /> : <ChannelIcon channel={c} size={22} strong={unread} />}</View>
      <Text
        numberOfLines={1}
        style={{ flex: 1, fontSize: 16, color: c.muted ? t.faint : t.text, fontWeight: unread ? '900' : '400' }}
      >
        {label}
      </Text>
      {hasDraft ? <Icon name="edit-2" size={15} color={t.muted} /> : null}
      {c.muted ? <Icon name="bell-off" size={15} color={t.faint} /> : null}
      <HuddleRowBadge channelId={c.id} />
      <Badge count={mentions} />
    </Pressable>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16 },
  lead: { alignItems: 'center' },
});
