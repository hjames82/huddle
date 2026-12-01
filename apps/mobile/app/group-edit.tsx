import React, { useState } from 'react';
import { Alert, Pressable, View } from 'react-native';
import { Text } from '../src/ui/Text';
import { router, useLocalSearchParams } from 'expo-router';
import { groupHandleProblem, normalizeGroupHandle } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { usePeople } from '../src/people';
import { useTheme } from '../src/theme';
import { Avatar, Button, ChannelIcon, ErrorText, Field, Icon, SearchField, SectionTitle } from '../src/components/ui';
import { FormScroll } from '../src/ui/keyboard';
import { RequireWorkspace } from '../src/components/RequireWorkspace';

/** Create (no id) or edit (?id=) a user group. */
export default function GroupEditScreen() {
  return (
    <RequireWorkspace>
      <GroupEdit />
    </RequireWorkspace>
  );
}

function GroupEdit() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const t = useTheme();
  const { state } = useStore();
  const { groupMap, refreshGroups } = usePeople();
  const g = id ? groupMap[id] : undefined;
  const ws = state.workspace!;
  const [name, setName] = useState(g?.name ?? '');
  const [handle, setHandle] = useState(g?.handle ?? '');
  const [touched, setTouched] = useState(!!g);
  const [description, setDescription] = useState(g?.description ?? '');
  const [memberIds, setMemberIds] = useState<string[]>(g?.memberIds ?? []);
  const [channelIds, setChannelIds] = useState<string[]>(g?.defaultChannelIds ?? []);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const h = normalizeGroupHandle(handle);
  const problem = handle ? groupHandleProblem(h) : null;
  const toggle = (l: string[], x: string) => (l.includes(x) ? l.filter((y) => y !== x) : [...l, x]);
  const people = Object.values(state.members)
    .filter((m) => !m.deactivated && m.displayName.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  const rooms = state.channels.filter((c) => (c.kind === 'public' || c.kind === 'private') && !c.isArchived).sort((a, b) => a.name.localeCompare(b.name));

  async function save() {
    setBusy(true);
    try {
      const body = { handle: h, name: name.trim(), description: description.trim(), memberIds, defaultChannelIds: channelIds };
      if (g) await api.updateGroup(ws.id, g.id, body);
      else await api.createGroup(ws.id, body);
      await refreshGroups();
      router.back();
    } catch (e) {
      Alert.alert('Could not save', errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const check = (on: boolean) => (
    <View style={{ width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: on ? t.accent : t.inputBorder, backgroundColor: on ? t.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
      {on ? <Icon name="check" size={14} color={t.onAccent} /> : null}
    </View>
  );

  return (
    <FormScroll style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ padding: 16, paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
      <Field
        label="Name"
        value={name}
        placeholder="e.g. Design team"
        onChangeText={(v) => {
          setName(v);
          if (!touched) setHandle(normalizeGroupHandle(v));
        }}
      />
      <Field
        label="Handle"
        value={handle}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="design"
        hint={problem ?? `People mention it as @${h || 'handle'}`}
        onChangeText={(v) => {
          setTouched(true);
          setHandle(v);
        }}
      />
      <Field label="Description (optional)" value={description} onChangeText={setDescription} placeholder="What does this group do?" />

      <SectionTitle style={{ paddingHorizontal: 0 }}>{`Members (${memberIds.length})`}</SectionTitle>
      <SearchField value={q} onChangeText={setQ} placeholder="Filter people" accessibilityLabel="Filter people" style={{ marginBottom: 6 }} />
      {people.map((m) => (
        <Pressable
          key={m.userId}
          onPress={() => setMemberIds((l) => toggle(l, m.userId))}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: memberIds.includes(m.userId) }}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}
        >
          {check(memberIds.includes(m.userId))}
          <Avatar name={m.displayName} url={m.avatarUrl} size={28} />
          <Text style={{ fontSize: 16, flex: 1 }}>{m.displayName}</Text>
        </Pressable>
      ))}

      <SectionTitle style={{ paddingHorizontal: 0 }}>Default channels</SectionTitle>
      <Text style={{ color: t.muted, fontSize: 13, marginBottom: 6 }}>Members are added to these channels when they join the group.</Text>
      {rooms.map((c) => (
        <Pressable
          key={c.id}
          onPress={() => setChannelIds((l) => toggle(l, c.id))}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: channelIds.includes(c.id) }}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}
        >
          {check(channelIds.includes(c.id))}
          <ChannelIcon channel={c} size={20} />
          <Text style={{ fontSize: 16 }}>{c.name}</Text>
        </Pressable>
      ))}
      <View style={{ height: 16 }} />
      <ErrorText>{problem}</ErrorText>
      <Button title={g ? 'Save changes' : 'Create group'} onPress={save} loading={busy} disabled={!name.trim() || !h || !!problem} />
    </FormScroll>
  );
}
