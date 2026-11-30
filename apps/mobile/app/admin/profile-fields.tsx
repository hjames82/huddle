import React, { useState } from 'react';
import { Alert, View } from 'react-native';
import { PROFILE_FIELD_TYPES, PROFILE_LIMITS, type ProfileField, type ProfileFieldType } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { AdminOnly } from '../../src/components/AdminOnly';
import { Button, Chip, Empty, ErrorText, Field, IconButton, Notice, SectionTitle, Sheet, SwitchRow, Text } from '../../src/components/ui';
import { useLoad } from '../../src/polish/bits';
import { FormScroll } from '../../src/ui/keyboard';

type Draft = { id: string | null; name: string; type: ProfileFieldType; options: string; visibility: 'everyone' | 'admins'; required: boolean };
const blank: Draft = { id: null, name: '', type: 'text', options: '', visibility: 'everyone', required: false };

/** polish: Admin → Profile fields (add, edit, reorder, remove) — same rules as the web. */
function ProfileFieldsAdmin() {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const { data: fields, setData, error, setError, reload } = useLoad(() => api.listProfileFields(ws.id).then((r) => r.fields), [ws.id]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const list = fields ?? [];

  async function save() {
    if (!draft) return;
    const options = draft.options
      .split('\n')
      .map((o) => o.trim())
      .filter(Boolean);
    if (!draft.name.trim()) return setError('Give the field a name.');
    if (draft.type === 'select' && options.length < 1) return setError('Add at least one option, one per line.');
    setBusy(true);
    setError(null);
    try {
      const b = { name: draft.name.trim(), type: draft.type, options: draft.type === 'select' ? options : [], visibility: draft.visibility, required: draft.required };
      if (draft.id) await api.updateProfileField(ws.id, draft.id, b);
      else await api.createProfileField(ws.id, b);
      setDraft(null);
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function move(i: number, d: -1 | 1) {
    const ids = list.map((f) => f.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    try {
      setData((await api.reorderProfileFields(ws.id, ids)).fields);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function remove(f: ProfileField) {
    Alert.alert(`Delete “${f.name}”?`, 'What people entered in this field is deleted too.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete', style: 'destructive', onPress: () => api.deleteProfileField(ws.id, f.id).then(reload, (e) => setError(errorMessage(e))) },
    ]);
  }

  return (
    <FormScroll style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ paddingBottom: 40 }}>
      <Notice icon="user">Fields like Team, Office or On-call show on everyone’s profile. People fill them in themselves; admins can edit them for anyone.</Notice>
      <View style={{ paddingHorizontal: 16 }}>
        <ErrorText>{draft ? null : error}</ErrorText>
        <Button icon="plus" title="Add field" onPress={() => (setError(null), setDraft(blank))} disabled={list.length >= PROFILE_LIMITS.fields} />
      </View>
      <SectionTitle>Fields</SectionTitle>
      {fields && list.length === 0 ? <Empty icon="user" title="No custom fields yet" body="Add one to collect the details your team looks for." /> : null}
      {list.map((f, i) => (
        <View key={f.id} style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 4, minHeight: 56, borderBottomWidth: 1, borderBottomColor: t.border }}>
          <View style={{ flex: 1, paddingVertical: 8 }}>
            <Text style={{ fontWeight: '700', fontSize: 16 }}>{f.name}</Text>
            <Text style={{ color: t.muted, fontSize: 13 }}>
              {PROFILE_FIELD_TYPES.find((x) => x.id === f.type)?.label ?? f.type}
              {f.visibility === 'admins' ? ' · Admins only' : ''}
              {f.required ? ' · Required' : ''}
            </Text>
          </View>
          <IconButton icon="arrow-up" accessibilityLabel={`Move ${f.name} up`} disabled={i === 0} onPress={() => move(i, -1)} />
          <IconButton icon="arrow-down" accessibilityLabel={`Move ${f.name} down`} disabled={i === list.length - 1} onPress={() => move(i, 1)} />
          <IconButton
            icon="edit-2"
            accessibilityLabel={`Edit ${f.name}`}
            onPress={() => (setError(null), setDraft({ id: f.id, name: f.name, type: f.type, options: f.options.join('\n'), visibility: f.visibility, required: f.required }))}
          />
          <IconButton icon="trash-2" accessibilityLabel={`Delete ${f.name}`} onPress={() => remove(f)} />
        </View>
      ))}
      <Sheet visible={!!draft} onClose={() => setDraft(null)} title={draft?.id ? 'Edit field' : 'New profile field'}>
        {draft ? (
          <View style={{ paddingHorizontal: 20, paddingBottom: 8 }}>
            <Field label="Name" value={draft.name} onChangeText={(name) => setDraft({ ...draft, name })} maxLength={PROFILE_LIMITS.fieldName} placeholder="Team" />
            <Text style={{ fontSize: 15, fontWeight: '700', marginBottom: 6 }}>Type</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
              {PROFILE_FIELD_TYPES.map((ty) => (
                <Chip key={ty.id} label={ty.label} selected={draft.type === ty.id} onPress={() => setDraft({ ...draft, type: ty.id })} />
              ))}
            </View>
            {draft.type === 'select' ? (
              <Field label="Options" hint="One per line." multiline value={draft.options} onChangeText={(options) => setDraft({ ...draft, options })} />
            ) : null}
          </View>
        ) : null}
        {draft ? (
          <>
            <SwitchRow title="Only admins can see it" value={draft.visibility === 'admins'} onValueChange={(v) => setDraft({ ...draft, visibility: v ? 'admins' : 'everyone' })} />
            <SwitchRow title="Required" subtitle="People are asked to fill it in" value={draft.required} onValueChange={(required) => setDraft({ ...draft, required })} />
            <View style={{ paddingHorizontal: 20, paddingTop: 12 }}>
              <ErrorText>{error}</ErrorText>
              <Button title={draft.id ? 'Save changes' : 'Add field'} onPress={save} loading={busy} />
            </View>
          </>
        ) : null}
      </Sheet>
    </FormScroll>
  );
}

export default function Screen() {
  return (
    <AdminOnly>
      <ProfileFieldsAdmin />
    </AdminOnly>
  );
}
