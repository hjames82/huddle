import React from 'react';
import { View } from 'react-native';
import { channelColor, type Channel } from '@huddle/shared';
import { useTheme } from '../theme';
import { Text } from './Text';
import { Icon } from './Icon';

/**
 * A channel's icon: its emoji on a coloured rounded square when it has one, otherwise
 * `#` (or a lock for private channels) in the secondary colour.
 */
export function ChannelIcon({
  channel,
  size = 22,
  color,
  strong,
}: {
  channel: Pick<Channel, 'id' | 'kind' | 'iconEmoji' | 'iconColor'>;
  size?: number;
  /** Glyph colour for the plain # / lock (e.g. white on the header). */
  color?: string;
  /** Unread rows use the primary text colour for the #. */
  strong?: boolean;
}) {
  const t = useTheme();
  if (channel.iconEmoji) {
    return (
      <View
        style={{ width: size, height: size, borderRadius: Math.round(size * 0.27), backgroundColor: channelColor(channel), alignItems: 'center', justifyContent: 'center' }}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <Text style={{ fontSize: Math.round(size * 0.62), lineHeight: Math.round(size * 0.9) }}>{channel.iconEmoji}</Text>
      </View>
    );
  }
  const c = color ?? (strong ? t.text : t.muted);
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {channel.kind === 'private' ? (
        <Icon name="lock" size={Math.round(size * 0.72)} color={c} />
      ) : (
        <Text style={{ fontSize: Math.round(size * 0.82), color: c, fontWeight: strong ? '900' : '400' }}>#</Text>
      )}
    </View>
  );
}
