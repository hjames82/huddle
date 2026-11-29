import React, { useEffect, useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { Text } from '../src/ui/Text';
import { router } from 'expo-router';
import type { Workspace } from '@huddle/shared';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { api, errorMessage } from '../src/api';
import { Avatar, Button, ErrorText, Field, Row, SectionTitle } from '../src/components/ui';

/** Extract the token from a pasted invite link (…/invite/<token>) or a bare token. */
function inviteToken(input: string): string {
  const v = input.trim();
  const m = /invite\/([A-Za-z0-9_-]+)/.exec(v);
  return m ? m[1] : v;
}

export default function Workspaces() {
  const t = useTheme();
  const { state, actions } = useStore();
  const [joinable, setJoinable] = useState<Workspace[]>([]);
  const [name, setName] = useState('');
  const [invite, setInvite] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    actions.refreshWorkspaces().catch(() => {});
    api.joinableWorkspaces().then((r) => setJoinable(r.workspaces)).catch(() => {});
  }, [actions]);

  async function open(id: string) {
    setBusy(id);
    try {
      await actions.selectWorkspace(id);
      router.replace('/home');
    } catch (e) {
      // auth: the workspace's security policy needs something first.
      const code = (e as { code?: string })?.code;
      if (code === 'two_factor_setup_required') return router.push(`/two-factor-setup?wid=${id}`);
      if (code === 'sign_in_method_required')
        return Alert.alert('Sign in another way', `${errorMessage(e)}. Sign out, then sign in that way.`, [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Sign out', onPress: () => actions.signOut().then(() => router.replace('/sign-in')) },
        ]);
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  async function create() {
    if (!name.trim()) return;
    setBusy('create');
    setError(null);
    try {
      const { workspace } = await api.createWorkspace({ name: name.trim() });
      await actions.refreshWorkspaces();
      await open(workspace.id);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  }

  async function join(id: string) {
    try {
      await api.joinWorkspace(id);
      await actions.refreshWorkspaces();
      await open(id);
    } catch (e) {
      Alert.alert('Could not join', errorMessage(e));
    }
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <ErrorText>{error}</ErrorText>
      {state.workspaces.length > 0 ? <SectionTitle>Your workspaces</SectionTitle> : null}
      {state.workspaces.map((w) => (
        <Row
          key={w.id}
          title={w.name}
          subtitle={w.role === 'owner' ? 'Owner' : w.role === 'admin' ? 'Admin' : w.role === 'guest' ? 'Guest' : 'Member'}
          left={<Avatar name={w.name} />}
          right={state.workspace?.id === w.id ? <Text style={{ color: t.accent }}>✓</Text> : busy === w.id ? <Text style={{ color: t.muted }}>…</Text> : null}
          onPress={() => open(w.id)}
        />
      ))}
      {joinable.length > 0 ? <SectionTitle>Your team is already here</SectionTitle> : null}
      {joinable.map((w) => (
        <Row key={w.id} title={w.name} subtitle="Your email domain can join" left={<Avatar name={w.name} />} right={<Text style={{ color: t.accent, fontWeight: '600' }}>Join</Text>} onPress={() => join(w.id)} />
      ))}

      <View style={{ paddingHorizontal: 16 }}>
        <SectionTitle>Have an invite?</SectionTitle>
        <Field value={invite} onChangeText={setInvite} placeholder="Paste the invite link" autoCapitalize="none" autoCorrect={false} />
        <Button kind="secondary" title="Open invite" disabled={!invite.trim()} onPress={() => router.push(`/invite/${inviteToken(invite)}`)} />

        <SectionTitle>Start a new workspace</SectionTitle>
        <Field value={name} onChangeText={setName} placeholder="e.g. Acme Inc" hint="You’ll be the owner. #general and #random are created for you." />
        <Button title="Create workspace" onPress={create} loading={busy === 'create'} disabled={!name.trim()} />

        <View style={{ height: 24 }} />
        <Button kind="ghost" title="Sign out" onPress={() => actions.signOut().then(() => router.replace('/sign-in'))} />
      </View>
    </ScrollView>
  );
}
