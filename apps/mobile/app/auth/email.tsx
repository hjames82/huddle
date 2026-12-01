import React, { useEffect, useRef, useState } from 'react';
import { ScrollView } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Text } from '../../src/ui/Text';
import { api, errorMessage } from '../../src/api';
import { deviceLabel } from '../../src/auth';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { Button, Loading } from '../../src/components/ui';
import { TwoFactorPrompt } from '../../src/components/AuthBits';
import { NameStep } from '../../src/components/SignInBits';
import { readable } from '../../src/layout/adaptive';

/** signin: huddle://auth/email?token=… — the emailed sign-in link, opened in the app. */
export default function EmailLinkReturn() {
  const t = useTheme();
  const { actions } = useStore();
  const params = useLocalSearchParams<{ token?: string }>();
  const [error, setError] = useState<string | null>(params.token ? null : 'This link is incomplete. Open the link from the email again.');
  const [pending, setPending] = useState<string | null>(null);
  const [askName, setAskName] = useState(false);
  const once = useRef(false);

  useEffect(() => {
    if (once.current || !params.token) return;
    once.current = true;
    api
      .verifyEmailSignIn({ token: params.token, device: deviceLabel() })
      .then(async (r) => {
        if (r.twoFactorRequired) return setPending(r.pendingToken);
        await actions.acceptToken(r.token);
        if (r.newAccount) setAskName(true);
        else router.replace('/');
      })
      .catch((e) => setError(errorMessage(e)));
  }, [params.token, actions]);

  const page = (children: React.ReactNode) => (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={[{ padding: 24, paddingTop: 72 }, readable()]} keyboardShouldPersistTaps="handled">
      {children}
    </ScrollView>
  );
  if (askName) return page(<NameStep onDone={() => router.replace('/')} />);
  if (pending)
    return page(
      <TwoFactorPrompt
        pendingToken={pending}
        onCancel={() => router.replace('/sign-in')}
        onSignedIn={async (token) => {
          await actions.acceptToken(token);
          router.replace('/');
        }}
      />,
    );
  if (!error) return <Loading />;
  return page(
    <>
      <Text style={{ color: t.danger, fontSize: 16, marginBottom: 16 }}>{error}</Text>
      <Button title="Back to sign in" onPress={() => router.replace('/sign-in')} />
    </>,
  );
}
