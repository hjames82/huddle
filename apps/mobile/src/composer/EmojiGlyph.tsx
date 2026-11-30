import React from 'react';
import { Image } from 'react-native';
import { Text } from '../ui/Text';
import { emojiByName, emojiTokenName, type CustomEmoji } from '@huddle/shared';
import { customEmojiUri } from './customEmoji';
import { useFileKey } from '../useFileKey';

/** A standard emoji character, a custom emoji image, or `:name:` text if unknown. */
export function EmojiGlyph({ value, size = 16, custom }: { value: string; size?: number; custom: Map<string, CustomEmoji> }) {
  const name = emojiTokenName(value);
  if (!name) return <Text style={{ fontSize: size }}>{value}</Text>;
  return <EmojiByName name={name} size={size} custom={custom} />;
}

export function EmojiByName({ name, size = 16, custom }: { name: string; size?: number; custom: Map<string, CustomEmoji> }) {
  useFileKey(); // scale
  const c = custom.get(name);
  if (c) {
    return <Image source={{ uri: customEmojiUri(c) }} style={{ width: size * 1.25, height: size * 1.25 }} resizeMode="contain" accessibilityLabel={`:${name}:`} />;
  }
  const std = emojiByName(name);
  return <Text style={{ fontSize: size }}>{std ?? `:${name}:`}</Text>;
}
