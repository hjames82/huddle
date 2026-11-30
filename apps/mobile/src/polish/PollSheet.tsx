import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { POLL_MAX_OPTIONS, POLL_OPTION_MAX, POLL_QUESTION_MAX, validatePollInput } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { Button, Chip, ErrorText, Field, IconButton, Sheet, SwitchRow, Text } from '../components/ui';

const DURATIONS = [
  { id: 'none', label: 'No end', ms: 0 },
  { id: '1h', label: '1 hour', ms: 3_600_000 },
  { id: '1d', label: '1 day', ms: 86_400_000 },
  { id: '1w', label: '1 week', ms: 7 * 86_400_000 },
];

/** polish: "Create a poll" on mobile (composer + → Poll) — question, 2–10 options, single/multiple, anonymous, closing time. */
export function PollSheet({ visible, onClose, channelId, parentId }: { visible: boolean; onClose: () => void; channelId: string; parentId?: string }) {
  const t = useTheme();
  const { state, actions } = useStore();
  const wid = state.workspace!.id;
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multiple, setMultiple] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [duration, setDuration] = useState('none');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setQuestion('');
    setOptions(['', '']);
    setMultiple(false);
    setAnonymous(false);
    setDuration('none');
    setError(null);
  }, [visible]);

  async function create() {
    const ms = DURATIONS.find((d) => d.id === duration)?.ms ?? 0;
    const input = { question, options: options.filter((o) => o.trim()), multiple, anonymous, closesAt: ms ? new Date(Date.now() + ms).toISOString() : null, parentId };
    const problem = validatePollInput(input);
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      const { message } = await api.createPoll(wid, channelId, input);
      actions.dispatch({ type: 'message', message });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet visible={visible} onClose={onClose} title="Create a poll" maxHeight={0.92}>
      <View style={{ paddingHorizontal: 20, paddingBottom: 4 }}>
        <Field label="Question" value={question} onChangeText={setQuestion} placeholder="Where should we have the offsite?" maxLength={POLL_QUESTION_MAX} autoFocus />
        <Text style={{ fontSize: 15, fontWeight: '700', marginBottom: 6 }}>Options</Text>
        {options.map((o, i) => (
          <View key={i} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 4 }}>
            <Field
              containerStyle={{ flex: 1, marginBottom: 8 }}
              value={o}
              onChangeText={(v) => setOptions((l) => l.map((x, j) => (j === i ? v : x)))}
              placeholder={`Option ${i + 1}`}
              accessibilityLabel={`Option ${i + 1}`}
              maxLength={POLL_OPTION_MAX}
            />
            {options.length > 2 ? <IconButton icon="x" accessibilityLabel={`Remove option ${i + 1}`} onPress={() => setOptions((l) => l.filter((_, j) => j !== i))} /> : null}
          </View>
        ))}
        {options.length < POLL_MAX_OPTIONS ? <Button kind="ghost" size="sm" icon="plus" title="Add an option" onPress={() => setOptions((l) => [...l, ''])} style={{ alignSelf: 'flex-start' }} /> : null}
        <Text style={{ fontSize: 15, fontWeight: '700', marginTop: 12, marginBottom: 6 }}>Closes</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {DURATIONS.map((d) => (
            <Chip key={d.id} label={d.label} selected={duration === d.id} onPress={() => setDuration(d.id)} />
          ))}
        </View>
      </View>
      <View style={{ height: 8 }} />
      <SwitchRow title="Allow multiple choices" value={multiple} onValueChange={setMultiple} />
      <SwitchRow title="Anonymous" subtitle="Nobody sees who voted for what — not even you" value={anonymous} onValueChange={setAnonymous} />
      <View style={{ paddingHorizontal: 20, paddingTop: 12 }}>
        <ErrorText>{error}</ErrorText>
        <Button title="Post poll" icon="bar-chart-2" onPress={create} loading={busy} />
        <Text style={{ color: t.muted, fontSize: 12, textAlign: 'center', marginTop: 8 }}>Tip: you can also type /poll "Question" "A" "B"</Text>
      </View>
    </Sheet>
  );
}
