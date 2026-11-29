import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { Text } from '../src/ui/Text';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { api, errorMessage } from '../src/api';
import { deviceLabel } from '../src/auth';
import { Button, ErrorText, Field } from '../src/components/ui';
import { TwoFactorPrompt, useProviders } from '../src/components/AuthBits';
import { signInWithGoogle } from '../src/auth';

export default function SignIn() {
  const t = useTheme();
  const { actions } = useStore();
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const providers = useProviders();

  async function google() {
    setError(null);
    try {
      const r = await signInWithGoogle();
      if (!r) return;
      if ('error' in r) return setError(r.error);
      setBusy(true);
      const x = await api.exchangeLoginCode({ code: r.code, device: deviceLabel() });
      if (x.twoFactorRequired) return setPending(x.pendingToken);
      await actions.acceptToken(x.token);
      router.replace('/');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    setError(null);
    setBusy(true);
    try {
      if (mode === 'in') {
        const r = await actions.signIn(email.trim(), password);
        if (r) return setPending(r.pendingToken);
      } else await actions.signUp(email.trim(), password, name.trim());
      router.replace('/');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: 24, flexGrow: 1, justifyContent: 'center' }} keyboardShouldPersistTaps="handled">
          {pending ? (
            <TwoFactorPrompt
              pendingToken={pending}
              onCancel={() => (setPending(null), setPassword(''))}
              onSignedIn={async (token) => {
                await actions.acceptToken(token);
                router.replace('/');
              }}
            />
          ) : (
          <>
          <Text style={{ fontSize: 34, fontWeight: '800', color: t.text }}>Huddle</Text>
          <Text style={{ fontSize: 16, color: t.muted, marginTop: 6, marginBottom: 28 }}>
            {mode === 'in' ? 'Welcome back. Sign in to your team.' : 'Create your account — it takes a minute.'}
          </Text>
          {providers?.google ? (
            <>
              <Button kind="secondary" title={mode === 'in' ? 'Sign in with Google' : 'Sign up with Google'} onPress={google} />
              <Text style={{ textAlign: 'center', color: t.muted, marginVertical: 14, fontSize: 12 }}>OR</Text>
            </>
          ) : null}
          {mode === 'up' ? <Field label="Your name" value={name} onChangeText={setName} placeholder="Ada Lovelace" autoComplete="name" /> : null}
          <Field
            label="Email"
            value={email}
            onChangeText={setEmail}
            placeholder="you@company.com"
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
          />
          <Field
            label="Password"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            placeholder={mode === 'up' ? 'At least 8 characters' : ''}
            autoComplete={mode === 'in' ? 'current-password' : 'new-password'}
            onSubmitEditing={submit}
          />
          <ErrorText>{error}</ErrorText>
          <Button title={mode === 'in' ? 'Sign in' : 'Create account'} onPress={submit} loading={busy} />
          <View style={{ height: 12 }} />
          <Button
            kind="ghost"
            title={mode === 'in' ? 'New here? Create an account' : 'Already have an account? Sign in'}
            onPress={() => {
              setError(null);
              setMode(mode === 'in' ? 'up' : 'in');
            }}
          />
          {mode === 'in' ? <Button kind="ghost" title="Forgot your password?" onPress={() => router.push(`/forgot-password?email=${encodeURIComponent(email.trim())}`)} /> : null}
          </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
