import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../ui/Text';
import { router } from 'expo-router';
import type { Member, Message, MessageRef } from '@huddle/shared';
import { useTheme } from '../theme';
import { relative } from '../time';
import { plainText } from '../notifications';
import { channelLabel, useStore } from '../store';
import { Avatar } from './ui';
import { Icon } from '../ui/Icon';

function usePlace() {
  const { state } = useStore();
  return (r: MessageRef) => {
    if (r.channelKind === 'public' || r.channelKind === 'private') return r.channelName ? `#${r.channelName}` : 'a channel';
    const c = state.channels.find((x) => x.id === r.channelId);
    return c ? channelLabel(c, state.members, state.user?.id) : 'a direct message';
  };
}

/** A quoted message (shared original or a pasted message link). Tap to open it. */
export function QuoteCard({ r, members, compact }: { r: MessageRef; members: Record<string, Member>; compact?: boolean }) {
  const t = useTheme();
  const place = usePlace()(r);
  const name = members[r.userId]?.displayName ?? 'Former member';
  return (
    <Pressable
      onPress={() => router.push(r.parentId ? `/thread/${r.parentId}?focus=${r.id}` : `/channel/${r.channelId}?focus=${r.id}`)}
      accessibilityRole="link"
      accessibilityLabel={`Message from ${name} in ${place}. Open message`}
      style={[s.quote, { borderLeftColor: compact ? t.accent : t.borderStrong }]}
    >
      <View style={s.head}>
        <Avatar name={name} size={18} />
        <Text style={{ fontWeight: '900', fontSize: 13, marginLeft: 6 }}>{name}</Text>
        <Text style={{ color: t.muted, fontSize: 12, marginLeft: 6, flexShrink: 1 }} numberOfLines={1}>
          {place}
          {r.parentId ? ' · thread' : ''} · {relative(r.createdAt)}
        </Text>
      </View>
      {r.body ? (
        <Text style={{ color: t.text, fontSize: 15, marginTop: 2 }} numberOfLines={compact ? 3 : 12}>
          {plainText(r.body, members)}
        </Text>
      ) : r.isShare ? (
        <Text style={{ color: t.muted, fontSize: 13 }}>Shared a message</Text>
      ) : null}
      {r.attachmentCount > 0 ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 }}>
          <Icon name="paperclip" size={12} color={t.muted} />
          <Text style={{ color: t.muted, fontSize: 12 }}>
            {r.attachmentCount} {r.attachmentCount === 1 ? 'file' : 'files'}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/** Shared original (or "unavailable") and link previews under a message body. */
export function MessageRefs({ message: m, members }: { message: Message; members: Record<string, Member> }) {
  const t = useTheme();
  const unfurls = m.unfurls ?? [];
  if (!m.sharedMessageId && unfurls.length === 0) return null;
  return (
    <View style={{ marginTop: 4, gap: 6 }}>
      {m.sharedMessageId ? (
        m.shared?.available ? (
          <QuoteCard r={m.shared.message} members={members} />
        ) : (
          <View style={[s.quote, { borderLeftColor: t.borderStrong }]}>
            <Text style={{ color: t.muted, fontStyle: 'italic' }}>
              {m.shared ? 'This message is unavailable. It was deleted, or it’s in a conversation you can’t see.' : 'Shared a message'}
            </Text>
          </View>
        )
      ) : null}
      {unfurls.map((r) => (
        <QuoteCard key={r.id} r={r} members={members} compact />
      ))}
    </View>
  );
}

/** "replied to a thread · View thread" on replies also sent to the channel. */
export function ReplyContext({ message: m }: { message: Message }) {
  const t = useTheme();
  if (!m.parentId || !m.alsoInChannel) return null;
  return (
    <Pressable onPress={() => router.push(`/thread/${m.parentId}?focus=${m.id}`)} accessibilityRole="link" style={{ marginBottom: 2 }}>
      <Text style={{ color: t.muted, fontSize: 12 }}>
        replied to a thread · <Text style={{ color: t.link, fontWeight: '700' }}>View thread</Text>
      </Text>
    </Pressable>
  );
}

const s = StyleSheet.create({
  quote: { borderLeftWidth: 4, paddingLeft: 12, paddingVertical: 2 },
  head: { flexDirection: 'row', alignItems: 'center' },
});
