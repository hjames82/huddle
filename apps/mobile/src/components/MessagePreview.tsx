import React from 'react';
import { View } from 'react-native';
import type { Message } from '@huddle/shared';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { plainText } from '../notifications';
import { timeOf } from '../time';
import { Text } from '../ui/Text';
import { Avatar } from '../ui/primitives';

/** One-line summary of a message, shown at the top of its long-press sheet. */
export function MessagePreview({ message: m }: { message: Message }) {
  const t = useTheme();
  const { state } = useStore();
  const author = state.members[m.userId];
  const name = author?.displayName ?? 'Unknown';
  const text = plainText(m.body, state.members) || (m.attachments.length ? m.attachments.map((a) => a.filename).join(', ') : 'Message');
  return (
    <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 20, paddingBottom: 12 }}>
      <Avatar name={name} url={author?.avatarUrl} size={24} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 14 }} numberOfLines={1}>
          <Text style={{ fontWeight: '900' }}>{name}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }}>{`  ${timeOf(m.createdAt)}`}</Text>
        </Text>
        <Text style={{ fontSize: 14, color: t.muted, lineHeight: 19 }} numberOfLines={2}>
          {text}
        </Text>
      </View>
    </View>
  );
}
