import React, { useState } from 'react';
import { Alert, View } from 'react-native';
import { linkedMethods, SIGN_IN_METHOD_LABELS, type AccountSecurity, type LinkableProvider, type SignInMethod } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { linkAppleNative, linkProviderInBrowser } from '../auth';
import { useTheme } from '../theme';
import { Text } from '../ui/Text';
import { Button, ErrorText, Field, Row, SectionTitle, type IconName } from './ui';
import { useNativeApple } from './SignInBits';
import { useProviders } from './AuthBits';

/** signin: Account & security → "Ways to sign in" with link / unlink for Google and Apple. */

const ICONS: Record<SignInMethod, IconName> = { password: 'lock', email_link: 'mail', google: 'globe', apple: 'smartphone', sso: 'briefcase' };

export function SignInMethodsList({ s, reload }: { s: AccountSecurity; reload: () => Promise<void> }) {
  const t = useTheme();
  const providers = useProviders();
  const nativeApple = useNativeApple(providers);
  const [pending, setPending] = useState<{ action: 'link' | 'unlink'; provider: LinkableProvider } | null>(null);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const rows = linkedMethods(s).filter((m) => m.available || m.linked);

  async function act(action: 'link' | 'unlink', provider: LinkableProvider, pw?: string) {
    setError(null);
    setBusy(true);
    const label = SIGN_IN_METHOD_LABELS[provider];
    try {
      if (action === 'unlink') {
        await api.unlinkProvider(provider, { password: pw });
        Alert.alert('Unlinked', `${label} was removed. Devices signed in with it were signed out.`);
      } else {
        // iOS links Apple with the system sheet; everything else goes through the browser.
        const done = provider === 'apple' && nativeApple && providers?.appleNative ? await linkAppleNative(pw) : await linkProviderInBrowser(provider, pw);
        if (!done) return;
        Alert.alert('Linked', `You can now sign in with ${label}.`);
      }
      setPending(null);
      setPassword('');
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const choose = (action: 'link' | 'unlink', provider: LinkableProvider) => {
    setError(null);
    if (s.hasPassword) return setPending({ action, provider });
    if (action === 'link') return act('link', provider);
    const label = SIGN_IN_METHOD_LABELS[provider];
    Alert.alert(`Unlink ${label}?`, `You won’t be able to sign in with ${label} until you link it again.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Unlink', style: 'destructive', onPress: () => act('unlink', provider) },
    ]);
  };

  return (
    <>
      <SectionTitle>Ways to sign in</SectionTitle>
      {rows.map((m) => {
        const provider = m.method === 'google' || m.method === 'apple' ? (m.method as LinkableProvider) : null;
        const label = m.method === 'password' ? 'Password' : SIGN_IN_METHOD_LABELS[m.method];
        const subtitle =
          m.method === 'password'
            ? m.linked
              ? 'Set — sign in with your email and password'
              : 'Not set — set one under Password'
            : m.method === 'email_link'
              ? `On — we email ${s.email} a one-time code`
              : m.linked
                ? `Linked${m.detail ? ` · ${m.detail}` : ''}`
                : m.available
                  ? `Tap to link your ${label} account`
                  : 'Not offered on this server right now';
        return (
          <Row
            key={m.method}
            icon={ICONS[m.method]}
            title={label}
            subtitle={subtitle}
            right={provider && (m.linked || m.available) ? <Text style={{ color: m.linked ? t.danger : t.accentInk, fontWeight: '700', fontSize: 14 }}>{m.linked ? 'Unlink' : 'Link'}</Text> : null}
            onPress={provider && (m.linked || m.available) && !busy ? () => choose(m.linked ? 'unlink' : 'link', provider) : undefined}
          />
        );
      })}
      {pending ? (
        <View style={{ paddingHorizontal: 16, paddingTop: 6 }}>
          <Field
            label="Current password"
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoFocus
            autoComplete="current-password"
            hint={pending.action === 'link' ? `Confirm it’s you, then sign in to ${SIGN_IN_METHOD_LABELS[pending.provider]}.` : 'Devices signed in with it will be signed out.'}
          />
          <ErrorText>{error}</ErrorText>
          <Button
            kind={pending.action === 'unlink' ? 'danger' : 'primary'}
            title={`${pending.action === 'link' ? 'Link' : 'Unlink'} ${SIGN_IN_METHOD_LABELS[pending.provider]}`}
            loading={busy}
            disabled={!password}
            onPress={() => act(pending.action, pending.provider, password)}
          />
          <Button kind="ghost" title="Cancel" onPress={() => (setPending(null), setPassword(''), setError(null))} />
        </View>
      ) : (
        <ErrorText>{error}</ErrorText>
      )}
    </>
  );
}
