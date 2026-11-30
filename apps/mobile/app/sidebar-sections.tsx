import React, { useState } from 'react';
import { Alert, Pressable, View } from 'react-native';
import { Text, TextInput } from '../src/ui/Text';
import { router, useLocalSearchParams } from 'expo-router';
import { errorMessage } from '../src/api';
import { usePeople } from '../src/people';
import { useTheme } from '../src/theme';
import { Button, Empty, Field, IconButton, SectionTitle } from '../src/components/ui';
import { FormScroll } from '../src/ui/keyboard';

/** Create, rename, reorder and delete your sidebar sections. With ?channel=, the new section receives that conversation. */
export default function SidebarSectionsScreen() {
  const { channel } = useLocalSearchParams<{ channel?: string }>();
  const t = useTheme();
  const p = usePeople();
  const [name, setName] = useState('');
  const sections = [...p.sidebar.sections].sort((a, b) => a.position - b.position);
  const fail = (e: unknown) => Alert.alert('Something went wrong', errorMessage(e));

  async function create() {
    const n = name.trim();
    if (!n) return;
    try {
      const s = await p.createSection(n);
      setName('');
      if (channel) {
        await p.setItem(channel, { sectionId: s.id, starred: false });
        router.back();
      }
    } catch (e) {
      fail(e);
    }
  }

  return (
    <FormScroll style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ padding: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <Field label={channel ? 'New section for this conversation' : 'New section'} value={name} onChangeText={setName} placeholder="e.g. Projects" onSubmitEditing={create} returnKeyType="done" autoFocus={!!channel} />
      <Button title="Create section" onPress={create} disabled={!name.trim()} />
      <SectionTitle style={{ paddingHorizontal: 0 }}>Your sections</SectionTitle>
      {sections.length === 0 ? <Empty icon="layers" title="No sections yet" body="Sections help you group conversations, like “Projects” or “Clients”. They sync to all your devices." /> : null}
      {sections.map((s, i) => (
        <View key={s.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 2, paddingVertical: 4 }}>
          <TextInput
            defaultValue={s.name}
            onEndEditing={(e) => {
              const v = e.nativeEvent.text.trim();
              if (v && v !== s.name) p.renameSection(s.id, v).catch(fail);
            }}
            accessibilityLabel={`Rename ${s.name}`}
            style={{ flex: 1, backgroundColor: t.card, borderWidth: 1, borderColor: t.borderStrong, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 }}
          />
          <IconButton icon="arrow-up" disabled={i === 0} onPress={() => p.moveSection(s.id, -1).catch(fail)} accessibilityLabel={`Move ${s.name} up`} />
          <IconButton icon="arrow-down" disabled={i === sections.length - 1} onPress={() => p.moveSection(s.id, 1).catch(fail)} accessibilityLabel={`Move ${s.name} down`} />
          <IconButton
            icon="trash-2"
            color={t.danger}
            onPress={() =>
              Alert.alert(`Delete "${s.name}"?`, 'Its conversations move back to Channels and Direct messages.', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Delete', style: 'destructive', onPress: () => p.deleteSection(s.id).catch(fail) },
              ])
            }
            accessibilityLabel={`Delete ${s.name}`}
          />
        </View>
      ))}
    </FormScroll>
  );
}
