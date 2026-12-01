import React, { useState } from 'react';
import { FlatList, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { Avatar, Button, Chip, ErrorText, Icon, Row, SearchField } from '../src/components/ui';
import { leaveModalTo, RequireWorkspace } from '../src/components/RequireWorkspace';

/** Pick people → open a DM / group DM. With ?addTo=<channelId> it adds them to a channel instead. */
export default function NewDmScreen() {
  return (
    <RequireWorkspace>
      <NewDm />
    </RequireWorkspace>
  );
}

function NewDm() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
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
        leaveModalTo(`/channel/${channel.id}`);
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
      <View style={{ padding: 16, paddingBottom: 8 }}>
        <SearchField value={q} onChangeText={setQ} placeholder="Search people" accessibilityLabel="Search people" />
        {picked.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 10, flexGrow: 0 }} contentContainerStyle={{ gap: 6 }}>
            {picked.map((id) => (
              <Chip key={id} label={state.members[id]?.displayName ?? 'Unknown'} selected onRemove={() => setPicked((p) => p.filter((x) => x !== id))} accessibilityLabel={`Remove ${state.members[id]?.displayName}`} />
            ))}
          </ScrollView>
        ) : null}
        <View style={{ height: 8 }} />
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
              left={<Avatar name={m.displayName} url={m.avatarUrl} size={36} online={!!state.online[m.userId]} />}
              right={<View accessibilityRole="checkbox" accessibilityState={{ checked: on }} style={{ width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: on ? t.accent : t.inputBorder, backgroundColor: on ? t.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>{on ? <Icon name="check" size={14} color={t.onAccent} /> : null}</View>}
              onPress={() => setPicked((p) => (on ? p.filter((x) => x !== m.userId) : p.length < max ? [...p, m.userId] : p))}
            />
          );
        }}
      />
      <View style={{ padding: 16, paddingBottom: Math.max(insets.bottom, 16), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border }}>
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
