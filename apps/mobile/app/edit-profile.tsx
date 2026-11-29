import React, { useEffect, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { detectTimeZone, isValidTimeZone, PRONOUN_PRESETS } from '@huddle/shared';
import { localTimeText, useNow } from '../src/components/PeopleUI';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { Avatar, Button, Chip, Field, Icon, Text } from '../src/components/ui';

/** Name, photo, title, pronouns, phone and time zone. */
export default function EditProfile() {
  const t = useTheme();
  const { state, actions } = useStore();
  const ws = state.workspace;
  const me = state.me;
  const user = state.user;
  const [name, setName] = useState(user?.displayName ?? '');
  const [title, setTitle] = useState(me?.title ?? '');
  const [pronouns, setPronouns] = useState(user?.pronouns ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [timezone, setTimezone] = useState(user?.timezone ?? '');
  const [busy, setBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const now = useNow();

  // The profile may load after this screen mounts (e.g. a cold start); fill the fields once it does.
  useEffect(() => {
    if (!user) return;
    setName(user.displayName);
    setPronouns(user.pronouns ?? '');
    setPhone(user.phone ?? '');
    setTimezone(user.timezone ?? '');
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setTitle(me?.title ?? ''), [me?.userId, ws?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ws || !user) return null;

  async function pickPhoto() {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return;
    // The picker crops to a square; quality keeps it well under the 2 MB limit.
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: [1, 1], quality: 0.7 });
    if (r.canceled || !r.assets[0]) return;
    const a = r.assets[0];
    if (a.fileSize && a.fileSize > 2 * 1024 * 1024) return Alert.alert('Photo too large', 'Profile photos must be 2 MB or smaller.');
    setPhotoBusy(true);
    try {
      const form = new FormData();
      if (Platform.OS === 'web') {
        const blob = (a as { file?: File }).file ?? (await (await fetch(a.uri)).blob());
        form.append('file', blob, a.fileName ?? 'avatar.jpg');
      } else {
        form.append('file', { uri: a.uri, name: a.fileName ?? 'avatar.jpg', type: a.mimeType ?? 'image/jpeg' } as unknown as Blob);
      }
      const { user: u } = await api.uploadAvatar(form);
      actions.dispatch({ type: 'user', user: u });
      await actions.refreshMembers();
    } catch (e) {
      Alert.alert('Could not upload', errorMessage(e));
    } finally {
      setPhotoBusy(false);
    }
  }
  async function removePhoto() {
    try {
      const { user: u } = await api.removeAvatar();
      actions.dispatch({ type: 'user', user: u });
      await actions.refreshMembers();
    } catch (e) {
      Alert.alert('Could not remove', errorMessage(e));
    }
  }

  async function save() {
    const tz = timezone.trim();
    if (tz && !isValidTimeZone(tz)) return Alert.alert('Unknown time zone', 'Use a name like Europe/London or America/New_York, or tap "Use this device’s".');
    setBusy(true);
    try {
      const u = user!;
      if (pronouns !== (u.pronouns ?? '') || phone !== (u.phone ?? '') || (tz || null) !== (u.timezone ?? null)) {
        const r = await api.updateProfile({ pronouns: pronouns.trim(), phone: phone.trim(), timezone: tz || null });
        actions.dispatch({ type: 'user', user: r.user });
      }
      if (name.trim() && name.trim() !== u.displayName) {
        const r = await api.updateMe({ displayName: name.trim() });
        actions.dispatch({ type: 'user', user: r.user });
      }
      if (title !== (me?.title ?? '')) await api.updateMyMembership(ws!.id, { title });
      await actions.refreshMembers();
      router.back();
    } catch (e) {
      Alert.alert('Could not save', errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <View style={{ alignItems: 'center', marginBottom: 20 }}>
          <Pressable onPress={pickPhoto} accessibilityRole="button" accessibilityLabel="Change profile photo">
            <Avatar name={user.displayName} url={user.avatarUrl} size={88} />
            <View style={{ position: 'absolute', right: -6, bottom: -6, width: 30, height: 30, borderRadius: 15, backgroundColor: t.card, borderWidth: 1, borderColor: t.borderStrong, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="camera" size={15} color={t.text} />
            </View>
          </Pressable>
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
            <Button kind="ghost" size="sm" title={photoBusy ? 'Uploading…' : user.avatarUrl ? 'Change photo' : 'Add photo'} onPress={pickPhoto} disabled={photoBusy} />
            {user.avatarUrl ? <Button kind="ghost" size="sm" title="Remove" onPress={removePhoto} /> : null}
          </View>
        </View>
        <Field label="Display name" value={name} onChangeText={setName} autoComplete="name" />
        <Field label={`Title in ${ws.name}`} value={title} onChangeText={setTitle} placeholder="e.g. Product designer" />
        <Field label="Pronouns" value={pronouns} onChangeText={setPronouns} placeholder="e.g. they/them" autoCapitalize="none" containerStyle={{ marginBottom: 8 }} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 14 }}>
          {PRONOUN_PRESETS.map((p) => (
            <Chip key={p} label={p} selected={pronouns === p} onPress={() => setPronouns(p)} />
          ))}
        </View>
        <Field label="Phone" value={phone} onChangeText={setPhone} placeholder="+1 555 0100" keyboardType="phone-pad" />
        <Field
          label="Time zone"
          value={timezone}
          onChangeText={setTimezone}
          placeholder="e.g. Europe/London"
          autoCapitalize="none"
          autoCorrect={false}
          hint={timezone && isValidTimeZone(timezone.trim()) ? localTimeText(timezone.trim(), now) ?? undefined : 'An IANA time zone name'}
        />
        <Button kind="secondary" size="sm" icon="map-pin" title="Use this device’s time zone" style={{ alignSelf: 'flex-start', marginBottom: 20 }} onPress={() => setTimezone(detectTimeZone() ?? '')} />
        <Button title="Save changes" onPress={save} loading={busy} />
        <Text style={{ color: t.muted, fontSize: 13, textAlign: 'center', marginTop: 12 }}>{user.email}</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
