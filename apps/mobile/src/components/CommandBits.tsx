import React, { useState } from 'react';
import { Alert, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '../ui/Text';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { describeRecurrence, formatWhen, parseWhen, SNOOZE_PRESETS, type Reminder } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useStore } from '../store';
import { useOptionalCommands } from '../commands';
import { useTheme } from '../theme';
import { ActionSheet } from './ActionSheet';
import { MessageBody } from './MessageBody';
import { Button } from './ui';

/** iOS can't present a modal while another is still animating away. */
export function afterSheet(fn: () => void) {
  setTimeout(fn, Platform.OS === 'ios' ? 450 : 0);
}

const SUGGESTIONS = ['in 30 minutes', 'in 2 hours', 'at 5pm', 'tomorrow at 9am', 'on Monday', 'next week'];

/**
 * Pick a custom time by typing it ("friday at 3pm") — works the same on every platform
 * without a native date picker, and shows exactly when that is before confirming.
 */
export function WhenModal({
  visible,
  title,
  confirmLabel,
  onPick,
  onClose,
}: {
  visible: boolean;
  title: string;
  confirmLabel: string;
  onPick: (d: Date) => Promise<void> | void;
  onClose: () => void;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const cx = useOptionalCommands();
  const tz = cx?.tz ?? 'UTC';
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const parsed = text.trim() ? parseWhen(text, new Date(), tz) : null;

  async function confirm() {
    if (!parsed) return;
    setBusy(true);
    try {
      await onPick(parsed.at);
      setText('');
      onClose();
    } catch (e) {
      Alert.alert('Could not save', errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={s.backdrop} onPress={onClose} accessibilityLabel="Close" />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[s.sheet, { backgroundColor: t.card, paddingBottom: insets.bottom + 12 }]}>
          <Text style={{ color: t.text, fontSize: 17, fontWeight: '700', marginBottom: 10 }}>{title}</Text>
          <TextInput
            value={text}
            onChangeText={setText}
            autoFocus
            placeholder="e.g. tomorrow at 3pm"
            placeholderTextColor={t.muted}
            onSubmitEditing={confirm}
            accessibilityLabel="When"
            style={[s.input, { color: t.text, backgroundColor: t.surface, borderColor: t.border }]}
          />
          <View style={s.chips}>
            {SUGGESTIONS.map((x) => (
              <Pressable key={x} onPress={() => setText(x)} style={[s.chip, { borderColor: t.border, backgroundColor: t.surface }]}>
                <Text style={{ color: t.text, fontSize: 13 }}>{x}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={{ color: parsed || !text.trim() ? t.muted : t.danger, marginVertical: 8 }} accessibilityLiveRegion="polite">
            {!text.trim() ? `Times are in ${tz.replace(/_/g, ' ')}` : parsed ? `→ ${formatWhen(parsed.at)}` : 'Not sure when that is — try “in 2 hours” or “friday at 3pm”'}
          </Text>
          <Button title={confirmLabel} onPress={confirm} disabled={!parsed} loading={busy} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** Slash-command replies only you can see, shown above the composer. */
export function EphemeralNotes({ channelId, parentId = null }: { channelId: string; parentId?: string | null }) {
  const t = useTheme();
  const cx = useOptionalCommands();
  const { state } = useStore();
  if (!cx) return null;
  const list = cx.ephemerals.filter((e) => e.channelId === channelId && (e.parentId ?? null) === parentId);
  if (!list.length) return null;
  return (
    <View style={{ paddingHorizontal: 10, gap: 6, paddingBottom: 6 }}>
      {list.map((e) => (
        <View key={e.id} style={[s.eph, { borderColor: t.accent, backgroundColor: t.accentSoft }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Text style={{ color: t.text, fontWeight: '700' }}>Huddlebot</Text>
            <Text style={{ color: t.muted, fontSize: 12, marginLeft: 6, flex: 1 }}>Only visible to you</Text>
            <Pressable onPress={() => cx.dismissEphemeral(e.id)} accessibilityLabel="Dismiss" hitSlop={10}>
              <Text style={{ color: t.muted, fontSize: 16 }}>✕</Text>
            </Pressable>
          </View>
          <MessageBody body={e.text} members={state.members} meId={state.user?.id ?? ''} workspaceId={e.workspaceId} />
        </View>
      ))}
    </View>
  );
}

/** Mark complete / Snooze under Huddlebot's reminder messages. */
export function ReminderActions({ messageId }: { messageId: string }) {
  const t = useTheme();
  const cx = useOptionalCommands();
  const { state } = useStore();
  const [snooze, setSnooze] = useState(false);
  const [custom, setCustom] = useState(false);
  const r = cx?.reminders.find((x) => x.botMessageId === messageId);
  const wid = state.workspace?.id;
  if (!cx || !r || !wid) return null;
  const run = async (fn: () => Promise<{ reminder: Reminder }>) => {
    try {
      cx.upsertReminder((await fn()).reminder);
    } catch (e) {
      Alert.alert('Error', errorMessage(e));
    }
  };
  const snoozeTo = (d: Date) => run(() => api.updateReminder(wid, r.id, { remindAt: d.toISOString() }));
  if (r.status === 'completed' || (r.recurrence && r.completedAt && r.firedAt && r.completedAt >= r.firedAt))
    return <Text style={{ color: t.muted, fontSize: 13, marginTop: 4 }}>✓ Marked complete</Text>;
  if (r.status === 'pending' && !r.recurrence) return <Text style={{ color: t.muted, fontSize: 13, marginTop: 4 }}>Snoozed until {formatWhen(r.remindAt)}</Text>;
  return (
    <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
      <Pressable onPress={() => run(() => api.completeReminder(wid, r.id))} style={[s.small, { borderColor: t.border, backgroundColor: t.surface }]} accessibilityRole="button">
        <Text style={{ color: t.text, fontWeight: '600', fontSize: 13 }}>✓ Mark complete</Text>
      </Pressable>
      {!r.recurrence ? (
        <Pressable onPress={() => setSnooze(true)} style={[s.small, { borderColor: t.border, backgroundColor: t.surface }]} accessibilityRole="button">
          <Text style={{ color: t.text, fontWeight: '600', fontSize: 13 }}>Snooze…</Text>
        </Pressable>
      ) : (
        <Text style={{ color: t.muted, fontSize: 12, alignSelf: 'center' }}>Repeats {describeRecurrence(r.recurrence)}</Text>
      )}
      <ActionSheet
        visible={snooze}
        onClose={() => setSnooze(false)}
        title="Snooze reminder"
        actions={[
          ...SNOOZE_PRESETS.map((p) => ({ label: p.label, onPress: () => void snoozeTo(p.at(new Date(), cx.tz)) })),
          { label: 'Custom…', onPress: () => afterSheet(() => setCustom(true)) },
        ]}
      />
      <WhenModal visible={custom} title="Snooze until…" confirmLabel="Snooze" onPick={snoozeTo} onClose={() => setCustom(false)} />
    </View>
  );
}

const s = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: { borderTopLeftRadius: 16, borderTopRightRadius: 16, padding: 16 },
  input: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 11, fontSize: 16 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 10 },
  chip: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5 },
  eph: { borderLeftWidth: 3, borderRadius: 10, padding: 10 },
  small: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
});
