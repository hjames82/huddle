import React from 'react';
import { View } from 'react-native';
import { channelColor, type Channel } from '@huddle/shared';
import { Text } from './Text';
import { Icon } from './Icon';

/**
 * A channel's icon (v2): a rounded tile in the channel's colour with its emoji, or a white
 * `#` (a lock for private channels) when it has none.
 */
export function ChannelIcon({
  channel,
  size = 22,
}: {
  channel: Pick<Channel, 'id' | 'kind' | 'iconEmoji' | 'iconColor'>;
  size?: number;
  /** @deprecated v1 (glyph colour on the dark header); tiles carry their own colours now. */
  color?: string;
  /** @deprecated v1 (unread rows used a darker #). */
  strong?: boolean;
}) {
  const radius = Math.round(size * 0.29);
  return (
    <View
      style={{ width: size, height: size, borderRadius: radius, backgroundColor: channelColor(channel), alignItems: 'center', justifyContent: 'center' }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {channel.iconEmoji ? (
        <Text style={{ fontSize: Math.round(size * 0.55), lineHeight: Math.round(size * 0.8) }}>{channel.iconEmoji}</Text>
      ) : channel.kind === 'private' ? (
        <Icon name="lock" size={Math.round(size * 0.5)} color="#FFFFFF" />
      ) : (
        <Text style={{ fontSize: Math.round(size * 0.58), lineHeight: Math.round(size * 0.8), color: '#FFFFFF', fontWeight: '800' }}>#</Text>
      )}
    </View>
  );
}
