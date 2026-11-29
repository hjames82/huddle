import React, { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { CHANNEL_COLORS } from '@huddle/shared';
import { useTheme } from '../theme';
import { Text } from '../ui/Text';
import { Icon } from '../ui/Icon';
import { Button } from '../ui/primitives';
import { ChannelIcon } from '../ui/ChannelIcon';
import { EmojiPickerSheet } from '../composer/EmojiPickerSheet';

export interface IconValue {
  iconEmoji: string | null;
  iconColor: string | null;
}

/**
 * Channel icon editor: a live preview, "Choose emoji" (opens the emoji picker) and the
 * CHANNEL_COLORS swatches. Clearing the emoji falls back to the plain # icon.
 */
export function ChannelIconPicker({ id, kind, value, onChange }: { id: string; kind: 'public' | 'private'; value: IconValue; onChange: (v: IconValue) => void }) {
  const t = useTheme();
  const [picker, setPicker] = useState(false);
  const preview = { id, kind, iconEmoji: value.iconEmoji, iconColor: value.iconColor ?? CHANNEL_COLORS[0] };
  return (
    <View>
      <View style={s.top}>
        <ChannelIcon channel={value.iconEmoji ? preview : { ...preview, iconEmoji: null }} size={48} strong />
        <View style={{ flex: 1, flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Button kind="secondary" size="sm" icon="smile" title={value.iconEmoji ? 'Change emoji' : 'Choose emoji'} onPress={() => setPicker(true)} />
          {value.iconEmoji ? <Button kind="ghost" size="sm" title="Remove" onPress={() => onChange({ iconEmoji: null, iconColor: null })} /> : null}
        </View>
      </View>
      {value.iconEmoji ? (
        <View style={s.swatches} accessibilityRole="radiogroup" accessibilityLabel="Icon colour">
          {CHANNEL_COLORS.map((c) => {
            const on = (value.iconColor ?? CHANNEL_COLORS[0]) === c;
            return (
              <Pressable
                key={c}
                onPress={() => onChange({ ...value, iconColor: c })}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                accessibilityLabel={`Colour ${c}`}
                style={[s.swatch, { borderColor: on ? t.text : 'transparent' }]}
              >
                <View style={[s.dot, { backgroundColor: c }]}>{on ? <Icon name="check" size={14} color="#FFFFFF" /> : null}</View>
              </Pressable>
            );
          })}
        </View>
      ) : (
        <Text style={{ color: t.muted, fontSize: 13, marginTop: 8 }}>Without an emoji the channel shows as {kind === 'private' ? 'a lock' : '#'}.</Text>
      )}
      <EmojiPickerSheet
        visible={picker}
        title="Channel icon"
        onClose={() => setPicker(false)}
        onPick={(e) => {
          if (e.startsWith(':')) return; // custom emoji can't be channel icons
          onChange({ iconEmoji: e, iconColor: value.iconColor ?? CHANNEL_COLORS[0] });
        }}
      />
    </View>
  );
}

const s = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 12 },
  swatch: { borderWidth: 2, borderRadius: 12, padding: 2 },
  dot: { width: 30, height: 30, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
});
