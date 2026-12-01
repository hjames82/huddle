import React, { useState } from 'react';
import { Alert, Pressable, RefreshControl, View, StyleSheet } from 'react-native';
import { Text, TextInput } from '../src/ui/Text';
import { router } from 'expo-router';
import { describeRecurrence, formatWhen, parseWhen, SNOOZE_PRESETS, type Reminder } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useCommands } from '../src/commands';
import { useTheme } from '../src/theme';
import { relative } from '../src/time';
import { ActionSheet, type SheetAction } from '../src/components/ActionSheet';
import { afterSheet, WhenModal } from '../src/components/CommandBits';
import { Button, Empty, SectionTitle } from '../src/components/ui';
import { FormScroll } from '../src/ui/keyboard';

export default function RemindersScreen() {
  const t = useTheme();
  const { state } = useStore();
  const cx = useCommands();
  const wid = state.workspace?.id;
  const [text, setText] = useState('');
  const [when, setWhen] = useState('in 1 hour');
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<Reminder | null>(null);
  const [custom, setCustom] = useState<Reminder | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const parsed = when.trim() ? parseWhen(when, cx.now, cx.tz) : null;

  const run = async (fn: () => Promise<{ reminder: Reminder }>) => {
    try {
      cx.upsertReminder((await fn()).reminder);
    } catch (e) {
      Alert.alert('Error', errorMessage(e));
    }
  };

  async function add() {
    if (!wid || !text.trim() || !parsed) return;
    setBusy(true);
    try {
      const { reminder } = await api.createReminder(wid, { text: text.trim(), when });
      cx.upsertReminder(reminder);
      setText('');
    } catch (e) {
      Alert.alert('Could not add reminder', errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const due = cx.reminders.filter((r) => r.status === 'fired');
  const upcoming = cx.reminders.filter((r) => r.status === 'pending').sort((a, b) => a.remindAt.localeCompare(b.remindAt));
  const done = cx.reminders.filter((r) => r.status === 'completed');

  const sheetActions: SheetAction[] = menu
    ? [
        ...(menu.status !== 'completed' ? [{ label: 'Mark complete', icon: 'check' as const, onPress: () => void run(() => api.completeReminder(wid!, menu.id)) }] : []),
        ...(!menu.recurrence
          ? [
              ...SNOOZE_PRESETS.map((p) => ({ label: `${menu.status === 'pending' ? 'Change to' : 'Snooze'}: ${p.label}`, icon: 'clock' as const, onPress: () => void run(() => api.updateReminder(wid!, menu.id, { remindAt: p.at(new Date(), cx.tz).toISOString() })) })),
              { label: 'Custom time…', icon: 'calendar' as const, onPress: () => afterSheet(() => setCustom(menu)) },
            ]
          : []),
        ...(menu.messageId && menu.channelId ? [{ label: 'View conversation', icon: 'message-square' as const, onPress: () => router.push(`/channel/${menu.channelId}`) }] : []),
        {
          label: 'Delete reminder',
          icon: 'trash-2',
          destructive: true,
          onPress: () =>
            api
              .deleteReminder(wid!, menu.id)
              .then(() => cx.removeReminder(menu.id))
              .catch((e) => Alert.alert('Error', errorMessage(e))),
        },
      ]
    : [];

  const row = (r: Reminder) => (
    <Pressable
      key={r.id}
      onPress={() => setMenu(r)}
      style={({ pressed }) => [{ paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border, opacity: r.status === 'completed' ? 0.6 : 1 }, pressed && { backgroundColor: t.surface }]}
      accessibilityHint="Opens reminder options"
    >
      <Text style={{ color: r.status === 'fired' ? t.danger : t.muted, fontSize: 13, fontWeight: '700' }}>
        {r.status === 'completed'
          ? `Completed ${relative(r.completedAt ?? r.remindAt)}`
          : r.status === 'fired'
            ? `Due ${formatWhen(r.firedAt ?? r.remindAt, cx.now)}`
            : r.recurrence
              ? `Repeats ${describeRecurrence(r.recurrence)} · next ${formatWhen(r.remindAt, cx.now)}`
              : formatWhen(r.remindAt, cx.now)}
      </Text>
      <Text style={{ fontSize: 16, lineHeight: 22, marginTop: 2 }}>{r.text}</Text>
    </Pressable>
  );

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <FormScroll
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await cx.refreshReminders().catch(() => {});
              setRefreshing(false);
            }}
            tintColor={t.accentInk}
          />
        }
      >
        <View style={{ padding: 16, gap: 8 }}>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder="Remind me to…"
            accessibilityLabel="Remind me to"
            style={{ backgroundColor: t.card, borderColor: t.borderStrong, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 11, fontSize: 16 }}
          />
          <TextInput
            value={when}
            onChangeText={setWhen}
            placeholder="tomorrow at 9am"
            accessibilityLabel="When"
            style={{ backgroundColor: t.card, borderColor: t.borderStrong, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 11, fontSize: 16 }}
          />
          <Text style={{ color: parsed || !when.trim() ? t.muted : t.danger, fontSize: 13 }}>
            {parsed ? `→ ${parsed.recurrence ? describeRecurrence(parsed.recurrence) : formatWhen(parsed.at, cx.now)}` : 'Try “in 20 minutes”, “tomorrow at 9am” or “every weekday at 9am”'}
          </Text>
          <Button title="Add reminder" onPress={add} disabled={!text.trim() || !parsed} loading={busy} />
          <Text style={{ color: t.muted, fontSize: 13 }}>Tip: type /remind me to … in any conversation, or long-press a message.</Text>
        </View>
        {cx.reminders.length === 0 ? <Empty icon="clock" title="No reminders" body="Brokenbot will message you when a reminder is due." /> : null}
        {due.length ? <SectionTitle>Due</SectionTitle> : null}
        {due.map(row)}
        {upcoming.length ? <SectionTitle>Upcoming</SectionTitle> : null}
        {upcoming.map(row)}
        {done.length ? <SectionTitle>Completed</SectionTitle> : null}
        {done.map(row)}
      </FormScroll>
      <ActionSheet visible={!!menu} onClose={() => setMenu(null)} title={menu?.text} actions={sheetActions} />
      <WhenModal
        visible={!!custom}
        title="Remind me…"
        confirmLabel="Save"
        onPick={(d) => (custom ? run(() => api.updateReminder(wid!, custom.id, { remindAt: d.toISOString() })) : undefined)}
        onClose={() => setCustom(null)}
      />
    </View>
  );
}
