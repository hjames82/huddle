import React, { useState } from 'react';
import { Alert, Pressable, ScrollView, View } from 'react-native';
import { Text, TextInput } from '../src/ui/Text';
import { router, useLocalSearchParams } from 'expo-router';
import { errorMessage } from '../src/api';
import { usePeople } from '../src/people';
import { useTheme } from '../src/theme';
import { Button, Empty, Field, SectionTitle } from '../src/components/ui';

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
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ padding: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <Field label={channel ? 'New section for this conversation' : 'New section'} value={name} onChangeText={setName} placeholder="e.g. Projects" onSubmitEditing={create} returnKeyType="done" autoFocus={!!channel} />
      <Button title="Create section" onPress={create} disabled={!name.trim()} />
      <SectionTitle>Your sections</SectionTitle>
      {sections.length === 0 ? <Empty title="No sections yet" body="Sections help you group conversations, like “Projects” or “Clients”. They sync to all your devices." /> : null}
      {sections.map((s, i) => (
        <View key={s.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6 }}>
          <TextInput
            defaultValue={s.name}
            onEndEditing={(e) => {
              const v = e.nativeEvent.text.trim();
              if (v && v !== s.name) p.renameSection(s.id, v).catch(fail);
            }}
            accessibilityLabel={`Rename ${s.name}`}
            style={{ flex: 1, color: t.text, backgroundColor: t.surface, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 }}
          />
          <Pressable disabled={i === 0} onPress={() => p.moveSection(s.id, -1).catch(fail)} accessibilityLabel={`Move ${s.name} up`} style={{ padding: 8, opacity: i === 0 ? 0.3 : 1 }}>
            <Text style={{ color: t.text, fontSize: 18 }}>↑</Text>
          </Pressable>
          <Pressable
            disabled={i === sections.length - 1}
            onPress={() => p.moveSection(s.id, 1).catch(fail)}
            accessibilityLabel={`Move ${s.name} down`}
            style={{ padding: 8, opacity: i === sections.length - 1 ? 0.3 : 1 }}
          >
            <Text style={{ color: t.text, fontSize: 18 }}>↓</Text>
          </Pressable>
          <Pressable
            onPress={() =>
              Alert.alert(`Delete "${s.name}"?`, 'Its conversations move back to Channels and Direct messages.', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Delete', style: 'destructive', onPress: () => p.deleteSection(s.id).catch(fail) },
              ])
            }
            accessibilityLabel={`Delete ${s.name}`}
            style={{ padding: 8 }}
          >
            <Text style={{ color: t.danger, fontSize: 16 }}>✕</Text>
          </Pressable>
        </View>
      ))}
    </ScrollView>
  );
}
