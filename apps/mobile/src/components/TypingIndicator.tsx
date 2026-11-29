import React from 'react';
import { View } from 'react-native';
import { Text } from '../ui/Text';
import { typingKey, useStore } from '../store';
import { useTheme } from '../theme';

export function TypingIndicator({ channelId, parentId }: { channelId: string; parentId?: string | null }) {
  const t = useTheme();
  const { state } = useStore();
  const ids = Object.keys(state.typing[typingKey(channelId, parentId)] ?? {});
  const names = ids.map((id) => state.members[id]?.displayName ?? 'Someone');
  const label =
    names.length === 0 ? '' : names.length === 1 ? `${names[0]} is typing…` : names.length === 2 ? `${names[0]} and ${names[1]} are typing…` : 'Several people are typing…';
  return (
    <View style={{ height: 18, paddingHorizontal: 16 }}>
      <Text style={{ color: t.muted, fontSize: 12 }}>{label}</Text>
    </View>
  );
}
