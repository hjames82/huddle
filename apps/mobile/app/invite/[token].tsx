import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { Text } from '../../src/ui/Text';
import { router, useLocalSearchParams } from 'expo-router';
import type { Role } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { WorkspaceIcon } from '../../src/components/WorkspaceSwitcher';
import { Avatar, Button, ErrorText, Loading } from '../../src/components/ui';

/** Deep link target: huddle://invite/<token> (and pasted links from the workspace picker). */
export default function InviteScreen() {
  const t = useTheme();
  const { token } = useLocalSearchParams<{ token: string }>();
  const { state, actions } = useStore();
  const [info, setInfo] = useState<{ workspace: { id: string; name: string }; role: Role; email: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.previewInvite(String(token)).then(setInfo).catch((e) => setError(errorMessage(e)));
  }, [token]);

  if (!state.ready) return <Loading />;
  if (!state.user) {
    // polish: sign up (or in) right from the invitation; the token travels along so invite-only
    // servers accept the new account, and sign-in comes back here to accept.
    const q = (mode?: 'signup') => `/sign-in?invite=${encodeURIComponent(String(token))}${mode ? '&mode=signup' : ''}${info?.email ? `&email=${encodeURIComponent(info.email)}` : ''}`;
    return (
      <View style={{ flex: 1, padding: 24, paddingTop: 48, backgroundColor: t.bg, alignItems: 'center' }}>
        <ErrorText>{error}</ErrorText>
        {info ? (
          <>
            <WorkspaceIcon name={info.workspace.name} size={72} inverted />
            <Text style={{ fontSize: 24, fontWeight: '900', marginTop: 18, textAlign: 'center' }} accessibilityRole="header">
              Join {info.workspace.name}
            </Text>
            <Text style={{ color: t.muted, fontSize: 16, lineHeight: 22, marginTop: 6, marginBottom: 28, textAlign: 'center' }}>
              You’ve been invited as {info.role === 'guest' ? 'a guest' : info.role === 'admin' ? 'an admin' : info.role === 'owner' ? 'an owner' : 'a member'}
              {info.email ? ` (${info.email})` : ''}. Create an account or sign in to accept.
            </Text>
            <Button title="Create an account" onPress={() => router.push(q('signup') as never)} style={{ alignSelf: 'stretch' }} />
            <View style={{ height: 10 }} />
            <Button kind="secondary" title="I already have an account" onPress={() => router.push(q() as never)} style={{ alignSelf: 'stretch' }} />
          </>
        ) : !error ? (
          <Loading />
        ) : (
          <Button kind="secondary" title="Go to sign in" onPress={() => router.replace('/sign-in')} />
        )}
      </View>
    );
  }

  async function accept() {
    setBusy(true);
    setError(null);
    try {
      const { workspace } = await api.acceptInvite(String(token));
      await actions.refreshWorkspaces();
      await actions.selectWorkspace(workspace.id);
      router.replace('/home');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ flex: 1, padding: 24, paddingTop: 48, backgroundColor: t.bg, alignItems: 'center' }}>
      <ErrorText>{error}</ErrorText>
      {info ? (
        <>
          <WorkspaceIcon name={info.workspace.name} size={72} inverted />
          <Text style={{ fontSize: 24, fontWeight: '900', marginTop: 18, textAlign: 'center' }}>Join {info.workspace.name}</Text>
          <Text style={{ color: t.muted, fontSize: 16, lineHeight: 22, marginTop: 6, marginBottom: 28, textAlign: 'center' }}>
            You’ve been invited as {info.role === 'guest' ? 'a guest' : info.role === 'admin' ? 'an admin' : info.role === 'owner' ? 'an owner' : 'a member'}
            {info.email ? ` (${info.email})` : ''}.
          </Text>
          <Button title="Accept invitation" onPress={accept} loading={busy} style={{ alignSelf: 'stretch' }} />
        </>
      ) : !error ? (
        <Loading />
      ) : (
        <Button kind="secondary" title="Back" onPress={() => router.back()} />
      )}
    </View>
  );
}
