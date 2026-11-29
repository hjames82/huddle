import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { BrandMark } from '../src/components/Brand';
import { Text } from '../src/ui/Text';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { api, errorMessage } from '../src/api';
import { deviceLabel } from '../src/auth';
import { Button, ErrorText, Field } from '../src/components/ui';
import { TwoFactorPrompt, useProviders } from '../src/components/AuthBits';
import { signInWithGoogle } from '../src/auth';

export default function SignIn() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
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
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={{ backgroundColor: t.frame, paddingTop: insets.top + 28, paddingBottom: 28, paddingHorizontal: 24 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <BrandMark />
          <Text style={{ color: t.onFrame, fontSize: 28, fontWeight: '900' }}>Huddle</Text>
        </View>
        <Text style={{ color: t.onFrameMuted, fontSize: 16, marginTop: 12, lineHeight: 22 }}>Where your team talks, decides and gets things done.</Text>
      </View>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: 24, paddingBottom: insets.bottom + 24, flexGrow: 1 }} keyboardShouldPersistTaps="handled">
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
          <Text style={{ fontSize: 24, fontWeight: '900' }} accessibilityRole="header">
            {mode === 'in' ? 'Sign in' : 'Create your account'}
          </Text>
          <Text style={{ fontSize: 15, color: t.muted, marginTop: 4, marginBottom: 24 }}>
            {mode === 'in' ? 'Welcome back. Sign in to your team.' : 'It takes a minute.'}
          </Text>
          {providers?.google ? (
            <>
              <Button kind="secondary" icon="globe" title={mode === 'in' ? 'Sign in with Google' : 'Sign up with Google'} onPress={google} />
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: 18 }}>
                <View style={{ flex: 1, height: 1, backgroundColor: t.border }} />
                <Text style={{ color: t.muted, fontSize: 13, fontWeight: '700' }}>OR</Text>
                <View style={{ flex: 1, height: 1, backgroundColor: t.border }} />
              </View>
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
    </View>
  );
}
