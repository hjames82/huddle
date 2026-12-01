import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as AppleAuthentication from 'expo-apple-authentication';
import type { AuthProviders } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { nativeAppleAvailable } from '../auth';
import { Text } from '../ui/Text';
import { Button, ErrorText, Field } from './ui';

/**
 * signin: provider buttons (Sign in with Apple, Google), the "Or" divider and the first
 * sign-in name step. Apple's button follows the Human Interface Guidelines: the system
 * button on iOS, elsewhere black (light mode) / white (dark mode) with the Apple logo.
 */

export function OrDivider({ label = 'OR' }: { label?: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: 18 }}>
      <View style={{ flex: 1, height: 1, backgroundColor: t.border }} />
      <Text style={{ color: t.muted, fontSize: 13, fontWeight: '700' }}>{label}</Text>
      <View style={{ flex: 1, height: 1, backgroundColor: t.border }} />
    </View>
  );
}

export function useNativeApple(providers: AuthProviders | null) {
  const [native, setNative] = useState(false);
  useEffect(() => {
    let live = true;
    if (providers?.appleNative) nativeAppleAvailable().then((v) => live && setNative(v));
    return () => {
      live = false;
    };
  }, [providers?.appleNative]);
  return native;
}

/** Apple button: the native one on iOS, an HIG-styled one (web flow) elsewhere. */
export function AppleButton({ native, onPress, kind = 'signin' }: { native: boolean; onPress: () => void; kind?: 'signin' | 'continue' }) {
  const t = useTheme();
  if (native && Platform.OS === 'ios')
    return (
      <View style={{ marginBottom: 10 }}>
      <AppleAuthentication.AppleAuthenticationButton
        buttonType={kind === 'continue' ? AppleAuthentication.AppleAuthenticationButtonType.CONTINUE : AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
        buttonStyle={t.dark ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE : AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
        cornerRadius={10}
        style={{ width: '100%', height: 48 }}
        onPress={onPress}
      />
      </View>
    );
  const bg = t.dark ? '#FFFFFF' : '#000000';
  const fg = t.dark ? '#000000' : '#FFFFFF';
  const title = kind === 'continue' ? 'Continue with Apple' : 'Sign in with Apple';
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onPress} style={({ pressed }) => [s.provider, { backgroundColor: bg, opacity: pressed ? 0.85 : 1 }]}>
      <Ionicons name="logo-apple" size={20} color={fg} />
      <Text style={[s.providerText, { color: fg }]}>{title}</Text>
    </Pressable>
  );
}

export function GoogleButton({ onPress, title = 'Sign in with Google' }: { onPress: () => void; title?: string }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      onPress={onPress}
      style={({ pressed }) => [s.provider, { backgroundColor: t.card, borderWidth: 1, borderColor: t.borderStrong, opacity: pressed ? 0.85 : 1 }]}
    >
      <Ionicons name="logo-google" size={18} color={t.text} />
      <Text style={[s.providerText, { color: t.text }]}>{title}</Text>
    </Pressable>
  );
}

/** Shown once after an account is created by email link or Apple: confirm the display name. */
export function NameStep({ onDone }: { onDone: () => void }) {
  const t = useTheme();
  const { state, actions } = useStore();
  const [name, setName] = useState(state.user?.displayName ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setError(null);
    setBusy(true);
    try {
      const r = await api.updateMe({ displayName: name.trim() });
      actions.dispatch({ type: 'user', user: r.user });
      onDone();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }
  return (
    <View>
      <Text style={{ fontSize: 24, fontWeight: '900' }} accessibilityRole="header">
        Welcome to Broken
      </Text>
      <Text style={{ fontSize: 15, color: t.muted, marginTop: 4, marginBottom: 24 }}>Your account is ready. What should your teammates call you?</Text>
      <Field label="Your name" value={name} onChangeText={setName} autoFocus autoComplete="name" placeholder="Ada Lovelace" onSubmitEditing={save} maxLength={80} />
      <ErrorText>{error}</ErrorText>
      <Button title="Continue" onPress={save} loading={busy} disabled={!name.trim()} />
    </View>
  );
}

const s = StyleSheet.create({
  provider: { height: 48, borderRadius: 999, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginBottom: 10 },
  providerText: { fontSize: 17, fontWeight: '600' },
});
