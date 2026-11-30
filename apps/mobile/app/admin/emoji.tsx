import React, { useMemo, useState } from 'react';
import { Alert, FlatList, Image, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { canAddCustomEmoji, canDeleteCustomEmoji, CUSTOM_EMOJI_MAX_BYTES, type Audience, type CustomEmoji } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { AdminOnly } from '../../src/components/AdminOnly';
import { customEmojiUri, invalidateCustomEmoji, useCustomEmoji } from '../../src/composer/customEmoji';
import { Button, Empty, ErrorText, Field, IconButton, SearchField, SectionTitle, Segmented, Sheet, Text } from '../../src/components/ui';
import { formFile } from '../../src/polish/bits';

const NAME_RE = /^[a-z0-9_+-]{2,32}$/;

/** polish: Admin → Custom emoji (who can add, add from the photo library, remove). */
function EmojiAdmin() {
  const t = useTheme();
  const { state, actions } = useStore();
  const ws = state.workspace!;
  const me = state.user!;
  const { list } = useCustomEmoji(ws.id);
  const [q, setQ] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [picked, setPicked] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const shown = useMemo(() => list.filter((e) => e.name.includes(q.trim().toLowerCase())), [list, q]);
  const canAdd = canAddCustomEmoji(ws.role, ws.settings);

  async function setWho(v: Audience) {
    try {
      await api.updateWorkspace(ws.id, { settings: { whoCanAddEmoji: v } });
      await actions.reloadWorkspace();
    } catch (e) {
      setErr(errorMessage(e));
    }
  }

  async function pick() {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return;
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.8 });
    const a = r.canceled ? null : r.assets[0];
    if (!a) return;
    if (a.fileSize && a.fileSize > CUSTOM_EMOJI_MAX_BYTES) return Alert.alert('Image too large', 'Custom emoji must be 256 KB or smaller.');
    setName((a.fileName ?? '').replace(/\.[a-z0-9]+$/i, '').toLowerCase().replace(/[^a-z0-9_+-]+/g, '_').slice(0, 32));
    setPicked(a);
  }

  async function add() {
    if (!picked) return;
    const clean = name.trim().replace(/^:|:$/g, '').toLowerCase();
    if (!NAME_RE.test(clean)) return setErr('Use 2–32 lowercase letters, numbers, - _ or +.');
    setBusy(true);
    setErr(null);
    try {
      const form = new FormData();
      form.append('name', clean);
      await formFile(form, 'file', picked as never, `${clean}.png`);
      await api.addCustomEmoji(ws.id, form);
      invalidateCustomEmoji(ws.id);
      setPicked(null);
      setName('');
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function remove(e: CustomEmoji) {
    Alert.alert(`Remove :${e.name}:?`, 'Messages that use it will show the name as text.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: () =>
          api.deleteCustomEmoji(ws.id, e.id).then(
            () => invalidateCustomEmoji(ws.id),
            (x) => setErr(errorMessage(x)),
          ),
      },
    ]);
  }

  return (
    <>
      <FlatList
        style={{ flex: 1, backgroundColor: t.bg }}
        data={shown}
        keyExtractor={(e) => e.id}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={20}
        ListHeaderComponent={
          <View>
            <SectionTitle>Who can add custom emoji</SectionTitle>
            <View style={{ paddingHorizontal: 16 }}>
              <Segmented
                options={[
                  { label: 'Everyone', value: 'everyone' as Audience },
                  { label: 'Admins only', value: 'admins' as Audience },
                ]}
                value={ws.settings.whoCanAddEmoji}
                onChange={setWho}
              />
              <Text style={{ color: t.muted, fontSize: 13, marginTop: 6 }}>Guests can’t add emoji. People can remove the ones they added; admins can remove any.</Text>
            </View>
            <View style={{ padding: 16, gap: 10 }}>
              <ErrorText>{err}</ErrorText>
              {canAdd ? <Button icon="plus" title="Add emoji" onPress={pick} /> : null}
              <SearchField placeholder="Filter emoji" value={q} onChangeText={setQ} accessibilityLabel="Filter emoji" />
            </View>
            <SectionTitle>{`${list.length} custom emoji`}</SectionTitle>
          </View>
        }
        ListEmptyComponent={<Empty icon="smile" title={list.length ? 'No emoji match' : 'No custom emoji yet'} body={list.length ? undefined : "Add your team's logos, inside jokes and reactions."} />}
        renderItem={({ item: e }) => (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, minHeight: 52, borderBottomWidth: 1, borderBottomColor: t.border }}>
            <Image source={{ uri: customEmojiUri(e) }} style={{ width: 28, height: 28 }} accessibilityLabel={`:${e.name}:`} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontWeight: '700' }}>:{e.name}:</Text>
              <Text style={{ color: t.muted, fontSize: 12 }}>
                {(e.createdBy && state.members[e.createdBy]?.displayName) || 'Someone'} · {new Date(e.createdAt).toLocaleDateString()}
              </Text>
            </View>
            {canDeleteCustomEmoji(ws.role, me.id, e) ? <IconButton icon="trash-2" accessibilityLabel={`Remove :${e.name}:`} onPress={() => remove(e)} /> : null}
          </View>
        )}
      />
      <Sheet visible={!!picked} onClose={() => setPicked(null)} title="Add custom emoji">
        <View style={{ paddingHorizontal: 20, paddingBottom: 8 }}>
          {picked ? <Image source={{ uri: picked.uri }} style={{ width: 64, height: 64, alignSelf: 'center', marginBottom: 12 }} accessibilityLabel="Selected image" /> : null}
          <Field label="Name" value={name} onChangeText={setName} autoCapitalize="none" autoCorrect={false} hint="Used as :name: in messages and reactions." />
          <ErrorText>{err}</ErrorText>
          <Button title="Save emoji" onPress={add} loading={busy} disabled={!name.trim()} />
        </View>
      </Sheet>
    </>
  );
}

export default function Screen() {
  return (
    <AdminOnly>
      <EmojiAdmin />
    </AdminOnly>
  );
}
