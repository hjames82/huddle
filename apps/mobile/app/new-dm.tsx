import React, { useState } from 'react';
import { FlatList, View } from 'react-native';
import { Text } from '../src/ui/Text';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { Avatar, Button, ErrorText, Field, Row } from '../src/components/ui';

/** Pick people → open a DM / group DM. With ?addTo=<channelId> it adds them to a channel instead. */
export default function NewDm() {
  const t = useTheme();
  const { addTo } = useLocalSearchParams<{ addTo?: string }>();
  const { state, actions } = useStore();
  const ws = state.workspace!;
  const meId = state.user?.id;
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const max = addTo ? 500 : 8;

  const people = Object.values(state.members)
    .filter((m) => !m.deactivated && m.userId !== meId && m.displayName.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));

  async function go() {
    setBusy(true);
    setError(null);
    try {
      if (addTo) {
        await api.addChannelMembers(ws.id, addTo, picked);
        router.back();
      } else {
        const { channel } = await api.openDm(ws.id, picked);
        actions.dispatch({ type: 'channel', channel });
        router.dismiss();
        router.push(`/channel/${channel.id}`);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Stack.Screen options={{ title: addTo ? 'Add people' : 'New message' }} />
      <View style={{ padding: 12, paddingBottom: 0 }}>
        <Field value={q} onChangeText={setQ} placeholder="Search people" autoCorrect={false} />
        <ErrorText>{error}</ErrorText>
      </View>
      <FlatList
        data={people}
        keyExtractor={(m) => m.userId}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item: m }) => {
          const on = picked.includes(m.userId);
          return (
            <Row
              title={m.displayName}
              subtitle={m.role === 'guest' ? 'Guest' : m.title || m.email}
              left={<Avatar name={m.displayName} size={30} online={!!state.online[m.userId]} />}
              right={<Text style={{ color: on ? t.accent : t.border, fontSize: 20 }}>{on ? '●' : '○'}</Text>}
              onPress={() => setPicked((p) => (on ? p.filter((x) => x !== m.userId) : p.length < max ? [...p, m.userId] : p))}
            />
          );
        }}
      />
      <View style={{ padding: 12 }}>
        <Button
          title={addTo ? `Add ${picked.length || ''}`.trim() : picked.length > 1 ? 'Start group message' : 'Start message'}
          onPress={go}
          disabled={!picked.length}
          loading={busy}
        />
      </View>
    </View>
  );
}
