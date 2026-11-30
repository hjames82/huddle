import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, View } from 'react-native';
import { WorkspaceIcon } from '../src/components/WorkspaceSwitcher';
import { Text } from '../src/ui/Text';
import { router } from 'expo-router';
import type { Workspace } from '@huddle/shared';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { api, errorMessage } from '../src/api';
import { Avatar, Button, ErrorText, Field, Icon, Row, SectionTitle } from '../src/components/ui';
import { FormScroll } from '../src/ui/keyboard';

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
  const [canCreate, setCanCreate] = useState(true); // platform: who can create workspaces

  useEffect(() => {
    actions.refreshWorkspaces().catch(() => {});
    api.joinableWorkspaces().then((r) => setJoinable(r.workspaces)).catch(() => {});
    api.platformInfo().then((r) => setCanCreate(r.canCreateWorkspaces)).catch(() => {});
  }, [actions]);

  async function open(id: string) {
    setBusy(id);
    try {
      await actions.selectWorkspace(id);
      router.replace('/today');
    } catch (e) {
      // auth: the workspace's security policy needs something first.
      const code = (e as { code?: string })?.code;
      if (code === 'two_factor_setup_required') return router.push(`/two-factor-setup?wid=${id}`);
      // platform: suspended by the people who run the server.
      if (code === 'workspace_suspended')
        return Alert.alert('This workspace is suspended', 'The people who run this Huddle server have paused it. Nothing has been deleted. Ask your workspace owner for details.');
      // harden: an admin signed you out of this workspace; signing in again restores access.
      if (code === 'session_ended')
        return Alert.alert('Sign in again', errorMessage(e), [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Sign in again', onPress: () => actions.signOut().then(() => router.replace('/sign-in')) },
        ]);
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
    <FormScroll style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <View style={{ paddingHorizontal: 16, paddingTop: error ? 12 : 0 }}>
        <ErrorText>{error}</ErrorText>
      </View>
      {state.workspaces.length > 0 ? <SectionTitle>Your workspaces</SectionTitle> : null}
      {state.workspaces.map((w) => (
        <Row
          key={w.id}
          title={w.name}
          subtitle={`${w.role === 'owner' ? 'Owner' : w.role === 'admin' ? 'Admin' : w.role === 'guest' ? 'Guest' : 'Member'}${w.suspended ? ' · Suspended' : ''}`}
          left={<WorkspaceIcon name={w.name} size={40} inverted />}
          right={state.workspace?.id === w.id ? <Icon name="check" size={20} color={t.accentInk} /> : busy === w.id ? <ActivityIndicator color={t.accentInk} /> : <Icon name="chevron-right" size={18} color={t.faint} />}
          onPress={() => open(w.id)}
        />
      ))}
      {joinable.length > 0 ? <SectionTitle>Your team is already here</SectionTitle> : null}
      {joinable.map((w) => (
        <Row key={w.id} title={w.name} subtitle="Your email domain can join" left={<WorkspaceIcon name={w.name} size={40} inverted />} right={<Button size="sm" title="Join" onPress={() => join(w.id)} />} onPress={() => join(w.id)} />
      ))}

      <View style={{ paddingHorizontal: 16 }}>
        <SectionTitle style={{ paddingHorizontal: 0 }}>Have an invite?</SectionTitle>
        <Field value={invite} onChangeText={setInvite} placeholder="Paste the invite link" autoCapitalize="none" autoCorrect={false} />
        <Button kind="secondary" icon="mail" title="Open invite" disabled={!invite.trim()} onPress={() => router.push(`/invite/${inviteToken(invite)}`)} />

        {canCreate ? (
          <>
            <SectionTitle style={{ paddingHorizontal: 0 }}>Start a new workspace</SectionTitle>
            <Field value={name} onChangeText={setName} placeholder="e.g. Acme Inc" hint="You’ll be the owner. #general and #random are created for you." />
            <Button title="Create workspace" onPress={create} loading={busy === 'create'} disabled={!name.trim()} />
          </>
        ) : (
          <Text style={{ color: t.muted, fontSize: 13, lineHeight: 18, marginTop: 16 }}>Only the people who run this server can create new workspaces.</Text>
        )}

        <View style={{ height: 24 }} />
        <Button kind="ghost" icon="log-out" title="Sign out" onPress={() => actions.signOut().then(() => router.replace('/sign-in'))} />
      </View>
    </FormScroll>
  );
}
