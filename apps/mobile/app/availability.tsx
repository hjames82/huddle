import React, { useState } from 'react';
import { Alert, Pressable, View } from 'react-native';
import { Switch } from '../src/ui/primitives';
import { Text, TextInput } from '../src/ui/Text';
import { DND_PRESETS, formatWhen, isDndActive, type DndSchedule } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useCommands } from '../src/commands';
import { useTheme } from '../src/theme';
import { WhenModal } from '../src/components/CommandBits';
import { Button, Row, SectionTitle } from '../src/components/ui';
import { FormScroll } from '../src/ui/keyboard';

const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Away, pause notifications (DND) and the notification schedule. */
export default function AvailabilityScreen() {
  const t = useTheme();
  const { state, actions } = useStore();
  const cx = useCommands();
  const me = state.me;
  const wid = state.workspace?.id;
  const cur = me?.dndSchedule ?? null;
  const [custom, setCustom] = useState(false);
  const [on, setOn] = useState(!!cur);
  const [days, setDays] = useState<number[]>(cur?.days ?? [1, 2, 3, 4, 5]);
  const [start, setStart] = useState(cur?.start ?? '09:00');
  const [end, setEnd] = useState(cur?.end ?? '18:00');
  const [busy, setBusy] = useState(false);
  if (!me || !wid) return null;

  const update = async (b: Parameters<typeof api.updateAvailability>[1]) => {
    try {
      const { member } = await api.updateAvailability(wid, b);
      actions.dispatch({ type: 'member', member });
    } catch (e) {
      Alert.alert('Could not update', errorMessage(e));
    }
  };
  const snoozed = !!me.dndUntil && new Date(me.dndUntil) > cx.now;
  const paused = isDndActive(me, cx.now);

  async function saveSchedule() {
    if (on && (!HHMM.test(start) || !HHMM.test(end))) return Alert.alert('Check the times', 'Use 24-hour times like 09:00 and 18:00.');
    setBusy(true);
    const schedule: DndSchedule | null = on ? { days, start, end, tz: cx.tz } : null;
    await update({ dndSchedule: schedule });
    setBusy(false);
  }

  return (
    <FormScroll style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <SectionTitle>Availability</SectionTitle>
      <Row
        title="Set yourself as away"
        subtitle={me.manualAway ? 'Others see you as away' : 'Others see you as active while you’re online'}
        right={<Switch value={!!me.manualAway} onValueChange={(v) => update({ manualAway: v })} accessibilityLabel="Away" />}
      />

      <SectionTitle>Pause notifications</SectionTitle>
      <Text style={{ color: paused ? t.accentInk : t.muted, paddingHorizontal: 16, marginBottom: 6, fontSize: 14 }}>
        {snoozed ? `Paused until ${formatWhen(me.dndUntil!, cx.now)}` : paused ? 'Paused by your notification schedule' : 'Notifications are on'}
      </Text>
      {snoozed ? <Row icon="bell" title="Resume notifications" onPress={() => update({ dndUntil: null })} /> : null}
      {DND_PRESETS.map((p) => (
        <Row key={p.label} icon="bell-off" title={p.label === 'Until tomorrow' ? 'Until tomorrow (9:00 AM)' : `For ${p.label}`} onPress={() => update({ dndUntil: p.until(new Date(), cx.tz).toISOString() })} />
      ))}
      <Row title="Custom…" icon="calendar" onPress={() => setCustom(true)} chevron />

      <SectionTitle>Notification schedule</SectionTitle>
      <Row
        title="Only notify me during these hours"
        subtitle={`Times in ${cx.tz.replace(/_/g, ' ')}`}
        right={<Switch value={on} onValueChange={setOn} accessibilityLabel="Use a notification schedule" />}
      />
      <View style={{ paddingHorizontal: 16, opacity: on ? 1 : 0.4 }} pointerEvents={on ? 'auto' : 'none'}>
        <View style={{ flexDirection: 'row', gap: 6, marginVertical: 8 }}>
          {DAYS.map((d, i) => {
            const sel = days.includes(i);
            return (
              <Pressable
                key={i}
                onPress={() => setDays((l) => (sel ? l.filter((x) => x !== i) : [...l, i].sort()))}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: sel }}
                accessibilityLabel={DAY_NAMES[i]}
                style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: sel ? t.accent : t.border, backgroundColor: sel ? t.accentSoft : 'transparent' }}
              >
                <Text style={{ color: sel ? t.accentInk : t.text, fontWeight: '900' }}>{d}</Text>
              </Pressable>
            );
          })}
        </View>
        <View style={{ flexDirection: 'row', gap: 12, marginBottom: 12 }}>
          {[
            ['From', start, setStart],
            ['To', end, setEnd],
          ].map(([label, value, set]) => (
            <View key={label as string} style={{ flex: 1 }}>
              <Text style={{ fontSize: 15, fontWeight: '700', marginBottom: 6 }}>{label as string}</Text>
              <TextInput
                value={value as string}
                onChangeText={set as (v: string) => void}
                placeholder="09:00"
                keyboardType="numbers-and-punctuation"
                maxLength={5}
                accessibilityLabel={`${label} time`}
                style={{ backgroundColor: t.card, borderColor: t.borderStrong, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 11, fontSize: 16 }}
              />
            </View>
          ))}
        </View>
      </View>
      <View style={{ paddingHorizontal: 16 }}>
        <Button title="Save schedule" onPress={saveSchedule} loading={busy} />
      </View>
      <WhenModal visible={custom} title="Pause notifications until…" confirmLabel="Pause" onPick={(d) => update({ dndUntil: d.toISOString() })} onClose={() => setCustom(false)} />
    </FormScroll>
  );
}
