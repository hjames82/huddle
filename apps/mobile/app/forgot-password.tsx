import React, { useState } from 'react';

import { Text } from '../src/ui/Text';
import { router, useLocalSearchParams } from 'expo-router';
import { api, errorMessage } from '../src/api';
import { useTheme } from '../src/theme';
import { Button, ErrorText, Field } from '../src/components/ui';
import { FormScroll } from '../src/ui/keyboard';

/** Ask for a password reset link (the link opens the web app to choose a new password). */
export default function ForgotPassword() {
  const t = useTheme();
  const params = useLocalSearchParams<{ email?: string }>();
  const [email, setEmail] = useState(params.email ?? '');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setError(null);
    setBusy(true);
    try {
      await api.requestPasswordReset({ email: email.trim() });
      setSent(true);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormScroll style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ padding: 24 }} keyboardShouldPersistTaps="handled">
      {sent ? (
        <>
          <Text style={{ color: t.text, fontSize: 16, marginBottom: 12 }}>
            If an account exists for {email.trim()}, we’ve emailed it a link to choose a new password. The link works for 1 hour.
          </Text>
          <Text style={{ color: t.muted, fontSize: 14, marginBottom: 20 }}>No email? Check your spam folder, or try again in a few minutes.</Text>
          <Button title="Back to sign in" onPress={() => router.back()} />
        </>
      ) : (
        <>
          <Text style={{ color: t.muted, fontSize: 15, marginBottom: 20 }}>Enter the email you sign in with and we’ll send you a link to choose a new password.</Text>
          <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" autoFocus onSubmitEditing={submit} />
          <ErrorText>{error}</ErrorText>
          <Button title="Send reset link" onPress={submit} loading={busy} disabled={!email.trim()} />
        </>
      )}
    </FormScroll>
  );
}
