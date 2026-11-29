import React, { useState } from 'react';
import { ScrollView } from 'react-native';
import { Text } from '../src/ui/Text';
import { router } from 'expo-router';
import { canCreateChannel, normalizeChannelName } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { Button, ErrorText, Field, Segmented } from '../src/components/ui';

export default function NewChannel() {
  const t = useTheme();
  const { state, actions } = useStore();
  const ws = state.workspace!;
  const canPublic = canCreateChannel(ws.role, 'public', ws.settings);
  const canPrivate = canCreateChannel(ws.role, 'private', ws.settings);
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [kind, setKind] = useState<'public' | 'private'>(canPublic ? 'public' : 'private');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const { channel } = await api.createChannel(ws.id, { name, kind, topic });
      actions.dispatch({ type: 'channel', channel });
      router.dismiss();
      router.push(`/channel/${channel.id}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const normalized = normalizeChannelName(name);
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
      <Field label="Name" value={name} onChangeText={setName} placeholder="e.g. marketing" autoCapitalize="none" hint={normalized ? `Will be created as #${normalized}` : 'Lowercase letters, numbers, - and _'} />
      <Field label="Topic (optional)" value={topic} onChangeText={setTopic} placeholder="What’s it for?" />
      {canPublic && canPrivate ? (
        <>
          <Segmented
            value={kind}
            onChange={setKind}
            options={[
              { label: '# Public', value: 'public' },
              { label: '🔒 Private', value: 'private' },
            ]}
          />
          <Text style={{ color: t.muted, fontSize: 12, marginTop: 6, marginBottom: 16 }}>
            {kind === 'public' ? 'Anyone in the workspace can find and join it.' : 'Only people you add can see it.'}
          </Text>
        </>
      ) : null}
      <ErrorText>{error}</ErrorText>
      <Button title="Create channel" onPress={create} loading={busy} disabled={!normalized} />
    </ScrollView>
  );
}
