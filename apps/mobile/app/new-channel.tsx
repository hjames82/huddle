import React, { useState } from 'react';
import { View } from 'react-native';
import { Text } from '../src/ui/Text';
import { router } from 'expo-router';
import { canCreateChannel, canRequestChannel, normalizeChannelName } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { Button, ErrorText, Field, Notice, Segmented, useToast } from '../src/components/ui';
import { ChannelIconPicker, type IconValue } from '../src/components/ChannelIconPicker';
import { FormScroll } from '../src/ui/keyboard';
import { leaveModalTo, RequireWorkspace } from '../src/components/RequireWorkspace';

export default function NewChannelScreen() {
  return (
    <RequireWorkspace>
      <NewChannel />
    </RequireWorkspace>
  );
}

function NewChannel() {
  const t = useTheme();
  const { state, actions } = useStore();
  const ws = state.workspace!;
  // control: kinds you can't create directly may still be requested from an admin.
  const reqPublic = canRequestChannel(ws.role, 'public', ws.settings);
  const reqPrivate = canRequestChannel(ws.role, 'private', ws.settings);
  const canPublic = canCreateChannel(ws.role, 'public', ws.settings) || reqPublic;
  const canPrivate = canCreateChannel(ws.role, 'private', ws.settings) || reqPrivate;
  const toast = useToast();
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [kind, setKind] = useState<'public' | 'private'>(canPublic ? 'public' : 'private');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [icon, setIcon] = useState<IconValue>({ iconEmoji: null, iconColor: null });

  const asRequest = kind === 'public' ? reqPublic : reqPrivate;

  async function create() {
    setBusy(true);
    setError(null);
    try {
      if (asRequest) {
        await api.createRequest(ws.id, { kind: 'channel', details: { name, purpose: topic, kind } });
        toast('Request sent — an admin will review it');
        if (router.canDismiss()) router.dismiss();
        else router.replace('/home');
        return;
      }
      const { channel } = await api.createChannel(ws.id, { name, kind, topic, ...(icon.iconEmoji ? icon : {}) });
      actions.dispatch({ type: 'channel', channel });
      leaveModalTo(`/channel/${channel.id}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const normalized = normalizeChannelName(name);
  return (
    <FormScroll style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
      <Field label="Name" value={name} onChangeText={setName} placeholder="e.g. marketing" autoCapitalize="none" hint={normalized ? `Will be created as #${normalized}` : 'Lowercase letters, numbers, - and _'} />
      <Field label={asRequest ? 'What’s it for?' : 'Topic (optional)'} value={topic} onChangeText={setTopic} placeholder="What’s it for?" />
      {canPublic && canPrivate ? (
        <>
          <Segmented
            value={kind}
            onChange={setKind}
            options={[
              { label: 'Public', value: 'public', icon: 'hash' },
              { label: 'Private', value: 'private', icon: 'lock' },
            ]}
          />
          <Text style={{ color: t.muted, fontSize: 13, marginTop: 8, marginBottom: 16 }}>
            {kind === 'public' ? 'Anyone in the workspace can find and join it.' : 'Only people you add can see it.'}
          </Text>
        </>
      ) : null}
      <Text style={{ fontSize: 15, fontWeight: '700', marginBottom: 10 }}>Icon (optional)</Text>
      <View style={{ marginBottom: 20 }}>
        <ChannelIconPicker id={normalized || 'new'} kind={kind} value={icon} onChange={setIcon} />
      </View>
      {asRequest ? (
        <View style={{ marginBottom: 16 }}>
          <Notice>{`An admin approves new ${kind} channels here. We’ll send them your request; Brokenbot lets you know when it’s decided.`}</Notice>
        </View>
      ) : null}
      <ErrorText>{error}</ErrorText>
      <Button title={asRequest ? 'Send request' : 'Create channel'} onPress={create} loading={busy} disabled={!normalized} />
    </FormScroll>
  );
}
