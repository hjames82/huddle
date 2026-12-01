import React, { useCallback, useEffect, useState } from 'react';
import { Alert, View } from 'react-native';
import { Text } from '../src/ui/Text';
import { router, useFocusEffect } from 'expo-router';
import { PASSWORD_MIN_LENGTH, SIGN_IN_METHOD_LABELS, type AccountSecurity, type SessionInfo } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { relative } from '../src/time';
import { Button, ErrorText, Field, Row, SectionTitle } from '../src/components/ui';
import { RecoveryCodesView } from '../src/components/AuthBits';
import { SignInMethodsList } from '../src/components/SignInMethodsList';
import { FormScroll } from '../src/ui/keyboard';

type Panel = null | 'email' | 'password' | 'disable2fa' | 'codes';

/** Email, password, two-factor authentication and signed-in devices. */
export default function Security() {
  const t = useTheme();
  const { actions } = useStore();
  const [s, setS] = useState<AccountSecurity | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [panel, setPanel] = useState<Panel>(null);
  const [newEmail, setNewEmail] = useState('');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [a, b] = await Promise.all([api.accountSecurity(), api.listSessions()]);
    setS(a.security);
    setSessions(b.sessions);
  }, []);
  // Reload when coming back from the 2FA setup screen.
  useFocusEffect(
    useCallback(() => {
      load().catch((e) => setError(errorMessage(e)));
    }, [load]),
  );

  const open = (p: Panel) => {
    setPanel(p);
    setError(null);
    setCurrent('');
    setNext('');
    setCode('');
  };

  async function run(fn: () => Promise<unknown>, done?: string) {
    setError(null);
    setBusy(true);
    try {
      await fn();
      setPanel(null);
      await load();
      if (done) Alert.alert('Done', done);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => setError(null), [panel]);

  if (!s) return <View style={{ flex: 1, backgroundColor: t.bg }}>{error ? <ErrorText>{error}</ErrorText> : null}</View>;
  if (codes)
    return (
      <FormScroll style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ padding: 16 }}>
        <RecoveryCodesView codes={codes} onDone={() => setCodes(null)} />
      </FormScroll>
    );

  const others = sessions.filter((x) => !x.current);
  const form = (children: React.ReactNode) => (
    <View style={{ paddingHorizontal: 16, paddingTop: 6 }}>
      {children}
      <ErrorText>{error}</ErrorText>
      <Button kind="ghost" title="Cancel" onPress={() => setPanel(null)} />
    </View>
  );

  return (
    <FormScroll style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <SectionTitle>Email</SectionTitle>
      <Row
        icon="mail"
        title={s.email}
        subtitle={s.emailVerified ? 'Confirmed' : 'Not confirmed — tap to resend the link'}
        onPress={s.emailVerified ? undefined : () => run(() => api.sendVerificationEmail(), `We sent a confirmation link to ${s.email}.`)}
      />
      {s.pendingEmail ? <Text style={{ color: t.muted, fontSize: 13, paddingHorizontal: 16 }}>Waiting for you to confirm {s.pendingEmail}.</Text> : null}
      {panel === 'email'
        ? form(
            <>
              <Field label="New email" value={newEmail} onChangeText={setNewEmail} autoCapitalize="none" keyboardType="email-address" autoComplete="email" />
              {s.hasPassword ? <Field label="Current password" value={current} onChangeText={setCurrent} secureTextEntry autoComplete="current-password" /> : null}
              <Button
                title="Send confirmation"
                loading={busy}
                disabled={!newEmail.trim()}
                onPress={() => run(() => api.changeEmail({ email: newEmail.trim(), password: s.hasPassword ? current : undefined }), `Check ${newEmail.trim()} for a link to confirm the change.`)}
              />
            </>,
          )
        : <Row icon="edit-2" title="Change email" subtitle="We’ll ask you to confirm the new address" onPress={() => open('email')} chevron />}

      <SectionTitle>Password</SectionTitle>
      {panel === 'password'
        ? form(
            <>
              {s.hasPassword ? <Field label="Current password" value={current} onChangeText={setCurrent} secureTextEntry autoComplete="current-password" /> : null}
              <Field label="New password" value={next} onChangeText={setNext} secureTextEntry autoComplete="new-password" hint={`At least ${PASSWORD_MIN_LENGTH} characters`} />
              <Button
                title="Save password"
                loading={busy}
                disabled={next.length < PASSWORD_MIN_LENGTH}
                onPress={() => run(() => api.changePassword({ currentPassword: s.hasPassword ? current : undefined, newPassword: next }), 'Password saved. Your other devices were signed out.')}
              />
            </>,
          )
        : (
          <Row
            icon="lock"
            title={s.hasPassword ? 'Change password' : 'Set a password'}
            subtitle={s.hasPassword ? 'Signs you out on your other devices' : 'You sign in without a password. Add one to sign in with email and password too.'}
            onPress={() => open('password')}
            chevron
          />
        )}
      <SignInMethodsList s={s} reload={load} />

      <SectionTitle>Two-factor authentication</SectionTitle>
      {!s.twoFactorEnabled ? (
        <Row icon="shield" title="Set up two-factor authentication" subtitle="Ask for a code from an authenticator app when you sign in" onPress={() => router.push('/two-factor-setup')} chevron />
      ) : panel === 'disable2fa' || panel === 'codes' ? (
        form(
          <>
            {panel === 'disable2fa' && s.hasPassword ? <Field label="Password" value={current} onChangeText={setCurrent} secureTextEntry autoComplete="current-password" /> : null}
            <Field label="Code from your app (or a recovery code)" value={code} onChangeText={setCode} autoCapitalize="none" autoCorrect={false} textContentType="oneTimeCode" />
            <Button
              kind={panel === 'disable2fa' ? 'danger' : 'primary'}
              title={panel === 'disable2fa' ? 'Turn off' : 'Get new recovery codes'}
              loading={busy}
              disabled={!code.trim()}
              onPress={() =>
                panel === 'disable2fa'
                  ? run(() => api.disableTwoFactor({ password: s.hasPassword ? current : undefined, code }), 'Two-factor authentication is off.')
                  : run(async () => setCodes((await api.regenerateRecoveryCodes({ code })).recoveryCodes))
              }
            />
          </>,
        )
      ) : (
        <>
          <Row icon="shield" iconColor={t.success} title="On" subtitle={`${s.recoveryCodesLeft} recovery code${s.recoveryCodesLeft === 1 ? '' : 's'} left`} />
          <Row icon="key" title="New recovery codes" onPress={() => open('codes')} chevron />
          <Row icon="shield-off" title="Turn off two-factor authentication" onPress={() => open('disable2fa')} chevron />
        </>
      )}

      <SectionTitle>Where you’re signed in</SectionTitle>
      {sessions.map((x) => (
        <Row
          key={x.id}
          icon={/iphone|ipad|android|phone/i.test(x.label) ? 'smartphone' : 'monitor'}
          title={`${x.label}${x.current ? ' (this device)' : ''}`}
          subtitle={`${SIGN_IN_METHOD_LABELS[x.method]} · ${x.ip || 'unknown IP'} · ${x.current ? 'active now' : `active ${relative(x.lastUsedAt)}`}`}
          right={x.current ? null : <Text style={{ color: t.danger, fontWeight: '700', fontSize: 14 }}>Sign out</Text>}
          onPress={
            x.current
              ? undefined
              : () =>
                  Alert.alert(`Sign out ${x.label}?`, undefined, [
                    { text: 'Cancel', style: 'cancel' },
                    { text: 'Sign out', style: 'destructive', onPress: () => run(() => api.revokeSession(x.id)) },
                  ])
          }
        />
      ))}
      <ErrorText>{panel ? null : error}</ErrorText>
      <View style={{ padding: 16, gap: 10 }}>
        {others.length ? (
          <Button kind="secondary" title="Sign out all other devices" onPress={() => run(() => api.revokeOtherSessions(), 'Signed out of your other devices.')} />
        ) : null}
        <Button kind="ghost" title="Sign out of this device" onPress={() => actions.signOut().then(() => router.replace('/sign-in'))} />
      </View>

      <SectionTitle>Delete account</SectionTitle>
      <Row
        icon="user-x"
        iconColor={t.danger}
        destructive
        title="Delete account"
        subtitle="Permanently delete your account and personal data"
        onPress={() => router.push('/delete-account')}
        chevron
      />
    </FormScroll>
  );
}
