import React, { useEffect, useRef, useState } from 'react';
import { ScrollView } from 'react-native';
import { Text } from '../src/ui/Text';
import { router, useLocalSearchParams } from 'expo-router';
import { api, errorMessage } from '../src/api';
import { deviceLabel } from '../src/auth';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { Button, Loading } from '../src/components/ui';
import { TwoFactorPrompt } from '../src/components/AuthBits';
import { readable } from '../src/layout/adaptive';

/**
 * huddle://auth?code=… — normally caught by the in-app browser session on the sign-in screen;
 * this screen handles the deep link when the system opens the app with it instead.
 */
export default function AuthReturn() {
  const t = useTheme();
  const { actions } = useStore();
  const params = useLocalSearchParams<{ code?: string; error?: string; linked?: string }>();
  const [error, setError] = useState<string | null>(params.error ?? null);
  const [pending, setPending] = useState<string | null>(null);
  const once = useRef(false);

  useEffect(() => {
    if (once.current || !params.code || params.error) return;
    once.current = true;
    api
      .exchangeLoginCode({ code: params.code, device: deviceLabel() })
      .then(async (r) => {
        if (r.twoFactorRequired) return setPending(r.pendingToken);
        await actions.acceptToken(r.token);
        router.replace('/');
      })
      .catch((e) => setError(errorMessage(e)));
  }, [params.code, params.error, actions]);

  if (pending)
    return (
      <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={[{ padding: 24, paddingTop: 72 }, readable()]} keyboardShouldPersistTaps="handled">
        <TwoFactorPrompt
          pendingToken={pending}
          onCancel={() => router.replace('/sign-in')}
          onSignedIn={async (token) => {
            await actions.acceptToken(token);
            router.replace('/');
          }}
        />
      </ScrollView>
    );
  // signin: back from linking Google/Apple (normally caught by the auth session on the Security screen).
  if (params.linked && !error)
    return (
      <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={[{ padding: 24, paddingTop: 72 }, readable()]}>
        <Text style={{ fontSize: 16, marginBottom: 16 }}>{params.linked === 'apple' ? 'Apple' : 'Google'} is now linked to your account.</Text>
        <Button title="Continue" onPress={() => router.replace('/security')} />
      </ScrollView>
    );
  if (!error && params.code) return <Loading />;
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={[{ padding: 24, paddingTop: 72 }, readable()]}>
      <Text style={{ color: t.danger, fontSize: 16, marginBottom: 16 }}>{error ?? 'Sign-in didn’t finish. Please try again.'}</Text>
      <Button title="Back to sign in" onPress={() => router.replace('/sign-in')} />
    </ScrollView>
  );
}
