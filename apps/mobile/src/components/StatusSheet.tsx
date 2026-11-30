import React, { useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { CLEAR_AFTER_OPTIONS, clearAfterToDate, localTimeZone, type ClearAfter } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { Text, TextInput } from '../ui/Text';
import { Icon } from '../ui/Icon';
import { Sheet } from '../ui/Sheet';
import { Button, Chip } from '../ui/primitives';
import { EmojiPickerSheet } from '../composer/EmojiPickerSheet';
import { afterSheet } from './CommandBits';

export const STATUS_PRESETS = [
  { emoji: '📅', text: 'In a meeting', clear: '1h' as ClearAfter },
  { emoji: '🚌', text: 'Commuting', clear: '30m' as ClearAfter },
  { emoji: '🤒', text: 'Out sick', clear: 'today' as ClearAfter },
  { emoji: '🌴', text: 'On vacation', clear: 'never' as ClearAfter },
  { emoji: '🏠', text: 'Working remotely', clear: 'today' as ClearAfter },
];

/** Set, change or clear your status (emoji + text, optionally clearing itself later). */
export function StatusSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const t = useTheme();
  const { state, actions } = useStore();
  const me = state.me;
  const ws = state.workspace;
  const [emoji, setEmoji] = useState('');
  const [text, setText] = useState('');
  const [clearAfter, setClearAfter] = useState<ClearAfter>('never');
  const [picker, setPicker] = useState(false);
  const [pickerShown, setPickerShown] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setEmoji(me?.statusEmoji ?? '');
    setText(me?.statusText ?? '');
    setClearAfter('never');
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(e: string, tx: string, ca: ClearAfter) {
    if (!ws) return;
    setBusy(true);
    try {
      const expiresAt = clearAfterToDate(ca, new Date(), localTimeZone())?.toISOString() ?? null;
      const { member } = await api.setStatus(ws.id, { statusEmoji: e, statusText: tx, expiresAt });
      actions.dispatch({ type: 'member', member });
      onClose();
    } catch (err) {
      Alert.alert('Could not set status', errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const has = !!(me?.statusEmoji || me?.statusText);
  return (
    <>
      <Sheet visible={visible && !picker} onClose={onClose} title="Set a status">
        <View style={{ paddingHorizontal: 16 }}>
          <View style={[s.field, { borderColor: t.borderStrong, backgroundColor: t.card }]}>
            <Pressable
              onPress={() => {
                setPicker(true);
                afterSheet(() => setPickerShown(true));
              }}
              accessibilityRole="button"
              accessibilityLabel={emoji ? `Status emoji ${emoji}, change` : 'Choose a status emoji'}
              style={s.emojiBtn}
            >
              {emoji ? <Text style={{ fontSize: 20 }}>{emoji}</Text> : <Icon name="smile" size={20} color={t.muted} />}
            </Pressable>
            <TextInput
              value={text}
              onChangeText={setText}
              placeholder="What’s your status?"
              maxLength={100}
              accessibilityLabel="Status text"
              style={{ flex: 1, fontSize: 16, paddingVertical: 10 }}
            />
            {emoji || text ? (
              <Pressable onPress={() => (setEmoji(''), setText(''))} accessibilityLabel="Clear" hitSlop={10} style={{ padding: 6 }}>
                <Icon name="x-circle" size={18} color={t.faint} />
              </Pressable>
            ) : null}
          </View>
        </View>
        {STATUS_PRESETS.map((p) => (
          <Pressable
            key={p.text}
            onPress={() => {
              setEmoji(p.emoji);
              setText(p.text);
              setClearAfter(p.clear);
            }}
            accessibilityRole="button"
            style={({ pressed }) => [s.preset, pressed && { backgroundColor: t.surface }]}
          >
            <Text style={{ fontSize: 20, width: 28 }}>{p.emoji}</Text>
            <Text style={{ fontSize: 16, flex: 1 }}>{p.text}</Text>
            <Text style={{ fontSize: 13, color: t.muted }}>{CLEAR_AFTER_OPTIONS.find((o) => o.value === p.clear)?.label}</Text>
          </Pressable>
        ))}
        <Text style={{ fontSize: 13, fontWeight: '900', color: t.muted, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 8 }}>Clear after</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }}>
          {CLEAR_AFTER_OPTIONS.map((o) => (
            <Chip key={o.value} label={o.label} selected={clearAfter === o.value} onPress={() => setClearAfter(o.value)} />
          ))}
        </ScrollView>
        <View style={{ flexDirection: 'row', gap: 10, padding: 16 }}>
          {has ? <Button kind="secondary" title="Clear status" style={{ flex: 1 }} onPress={() => save('', '', 'never')} /> : null}
          <Button title="Save" style={{ flex: 1 }} loading={busy} disabled={!emoji && !text.trim()} onPress={() => save(emoji, text.trim(), clearAfter)} />
        </View>
      </Sheet>
      <EmojiPickerSheet
        visible={pickerShown}
        title="Status emoji"
        onClose={() => {
          setPickerShown(false);
          afterSheet(() => setPicker(false));
        }}
        onPick={(v) => setEmoji(v.startsWith(':') ? '' : v)}
      />
    </>
  );
}

const s = StyleSheet.create({
  field: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 12, paddingRight: 6, marginBottom: 8 },
  emojiBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  preset: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 16 },
});
