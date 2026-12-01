import React, { useState } from 'react';
import { AppBlocks } from './AppBlocks';
import { Alert, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '../ui/Text';
import { describeRecurrence, formatWhen, parseWhen, SNOOZE_PRESETS, type Reminder } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useStore } from '../store';
import { useOptionalCommands } from '../commands';
import { useTheme } from '../theme';
import { ActionSheet } from './ActionSheet';
import { MessageBody } from './MessageBody';
import { GiphyEphemeral } from './GiphyBits';
import { Button, Chip, Tag } from '../ui/primitives';
import { Sheet } from '../ui/Sheet';
import { Icon } from '../ui/Icon';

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
    <Sheet visible={visible} onClose={onClose} title={title}>
      <View style={{ paddingHorizontal: 16 }}>
        <TextInput
          value={text}
          onChangeText={setText}
          autoFocus
          placeholder="e.g. tomorrow at 3pm"
          onSubmitEditing={confirm}
          accessibilityLabel="When"
          style={[s.input, { backgroundColor: t.card, borderColor: t.borderStrong }]}
        />
        <View style={s.chips}>
          {SUGGESTIONS.map((x) => (
            <Chip key={x} label={x} selected={text === x} onPress={() => setText(x)} />
          ))}
        </View>
        <Text style={{ color: parsed || !text.trim() ? t.muted : t.danger, marginVertical: 12, fontSize: 14 }} accessibilityLiveRegion="polite">
          {!text.trim() ? `Times are in ${tz.replace(/_/g, ' ')}` : parsed ? `→ ${formatWhen(parsed.at)}` : 'Not sure when that is — try “in 2 hours” or “friday at 3pm”'}
        </Text>
        <Button title={confirmLabel} onPress={confirm} disabled={!parsed} loading={busy} />
      </View>
    </Sheet>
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
    <View style={{ gap: 6, paddingBottom: 6 }}>
      {list.map((e) => (
        <View key={e.id} style={[s.eph, { backgroundColor: t.surface, borderTopColor: t.border }]}>
          <View style={[s.bot, { backgroundColor: t.accent }]}>
            <Icon name="zap" size={18} color={t.onAccent} />
          </View>
          <View style={{ flex: 1 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Text style={{ fontWeight: '900', fontSize: 16 }}>{e.app?.name ?? 'Brokenbot'}</Text>
              <Tag label="App" />
              <View style={{ flex: 1 }} />
              <Pressable onPress={() => cx.dismissEphemeral(e.id)} accessibilityRole="button" accessibilityLabel="Dismiss" hitSlop={12}>
                <Icon name="x" size={18} color={t.muted} />
              </Pressable>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 2 }}>
              <Icon name="eye" size={12} color={t.muted} />
              <Text style={{ color: t.muted, fontSize: 12 }}>Only visible to you</Text>
            </View>
            {e.gif ? (
              <GiphyEphemeral e={e} preview={e.gif} />
            ) : e.blocks?.length ? (
              <AppBlocks blocks={e.blocks} workspaceId={e.workspaceId} ephemeralId={e.id} members={state.members} meId={state.user?.id ?? ''} />
            ) : (
              <MessageBody body={e.text} members={state.members} meId={state.user?.id ?? ''} workspaceId={e.workspaceId} />
            )}
          </View>
        </View>
      ))}
    </View>
  );
}

/** Mark complete / Snooze under Brokenbot's reminder messages. */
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
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}>
        <Icon name="check" size={14} color={t.success} />
        <Text style={{ color: t.muted, fontSize: 13 }}>Marked complete</Text>
      </View>
    );
  if (r.status === 'pending' && !r.recurrence) return <Text style={{ color: t.muted, fontSize: 13, marginTop: 4 }}>Snoozed until {formatWhen(r.remindAt)}</Text>;
  return (
    <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
      <Button kind="secondary" size="sm" icon="check" title="Mark complete" onPress={() => run(() => api.completeReminder(wid, r.id))} />
      {!r.recurrence ? (
        <Button kind="secondary" size="sm" icon="clock" title="Snooze…" onPress={() => setSnooze(true)} />
      ) : (
        <Text style={{ color: t.muted, fontSize: 12, alignSelf: 'center' }}>Repeats {describeRecurrence(r.recurrence)}</Text>
      )}
      <ActionSheet
        visible={snooze}
        onClose={() => setSnooze(false)}
        title="Snooze reminder"
        actions={[
          ...SNOOZE_PRESETS.map((p) => ({ label: p.label, icon: 'clock' as const, onPress: () => void snoozeTo(p.at(new Date(), cx.tz)) })),
          { label: 'Custom…', icon: 'calendar', onPress: () => afterSheet(() => setCustom(true)) },
        ]}
      />
      <WhenModal visible={custom} title="Snooze until…" confirmLabel="Snooze" onPick={snoozeTo} onClose={() => setCustom(false)} />
    </View>
  );
}

const s = StyleSheet.create({
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 11, fontSize: 16 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  eph: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth },
  bot: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
});
