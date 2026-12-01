import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { BrandMark } from '../src/components/Brand';
import { Text } from '../src/ui/Text';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EMAIL_SIGNIN_TTL_MINUTES, isSignupClosedError, type LoginResult, type SsoDiscovery } from '@huddle/shared';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { api, errorMessage } from '../src/api';
import { deviceLabel, signInWithAppleNative, signInWithAppleWeb, signInWithGoogle, type GoogleResult } from '../src/auth';
import { Button, ErrorText, Field, Icon } from '../src/components/ui';
import { resetProvidersCache, TwoFactorPrompt, useProviders } from '../src/components/AuthBits';
import { ServerAddress } from '../src/components/ServerAddress';
import { serverMissing } from '../src/config';
import { AppleButton, GoogleButton, NameStep, OrDivider, useNativeApple } from '../src/components/SignInBits';
import { signInWithSso } from '../src/sso';
import { FormScroll } from '../src/ui/keyboard';
import { readable } from '../src/layout/adaptive';

type Step = 'email' | 'choose' | 'sent' | 'signup' | 'sso';

/**
 * Sign in: email first, then a password or "email me a code" (the 6-digit code is entered
 * here, so you never leave the app); Apple and Google below. Also creates accounts.
 */
export default function SignInScreen() {
  // Switching servers remounts the screen so sign-in methods and SSO are fetched from the new one.
  const [gen, setGen] = useState(0);
  return <SignIn key={gen} onServerChanged={() => (resetProvidersCache(), setGen((g) => g + 1))} />;
}

function SignIn({ onServerChanged }: { onServerChanged: () => void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { actions } = useStore();
  // polish: opened from an invite link (huddle://invite/<token>) — the token lets invite-only
  // servers accept the sign-up, and we go back to the invitation afterwards to accept it.
  const params = useLocalSearchParams<{ invite?: string; mode?: string; email?: string }>();
  const invite = typeof params.invite === 'string' && params.invite ? params.invite : undefined;
  const home = invite ? `/invite/${encodeURIComponent(invite)}` : '/';
  const [joining, setJoining] = useState<string | null>(null);
  useEffect(() => {
    if (invite) api.previewInvite(invite).then((r) => setJoining(r.workspace.name), () => {});
  }, [invite]);
  const providers = useProviders();
  const nativeApple = useNativeApple(providers);
  const [step, setStep] = useState<Step>(params.mode === 'signup' ? 'signup' : 'email');
  const [email, setEmail] = useState(typeof params.email === 'string' ? params.email : '');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [closed, setClosed] = useState(false); // comingsoon: sign-ups are invite-only right now
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [askName, setAskName] = useState(false);
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [sso, setSso] = useState<SsoDiscovery | null>(null); // sso: the email's domain signs in with SSO

  useEffect(() => {
    if (step !== 'sent') return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [step]);

  const passwordOn = providers?.password !== false;
  const linkOn = !!providers?.emailLink;
  const appleOn = !!(providers?.apple || (providers?.appleNative && nativeApple));

  async function run(fn: () => Promise<void>) {
    setError(null);
    setClosed(false);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
      setClosed(isSignupClosedError(e));
    } finally {
      setBusy(false);
    }
  }

  /** A sign-in result: 2FA step, name step for new accounts, or into the app. */
  async function finish(r: LoginResult) {
    if (r.twoFactorRequired) return setPending(r.pendingToken);
    await actions.acceptToken(r.token);
    if (r.newAccount) setAskName(true);
    else router.replace(home as never);
  }

  async function fromBrowser(r: GoogleResult) {
    if (!r) return;
    if ('error' in r) return setError(r.error);
    await finish(await api.exchangeLoginCode({ code: r.code, device: deviceLabel() }));
  }

  const google = () => run(async () => fromBrowser(await signInWithGoogle(invite)));
  const apple = () =>
    run(async () => {
      if (nativeApple && providers?.appleNative) {
        const r = await signInWithAppleNative(invite);
        if (r) await finish(r);
      } else await fromBrowser(await signInWithAppleWeb(invite));
    });

  const sendLink = () =>
    run(async () => {
      await api.requestEmailSignIn({ email: email.trim(), platform: 'mobile', inviteToken: invite });
      setCode('');
      setStep('sent');
      setResendAt(Date.now() + 30_000);
    });

  const continueWithEmail = () => {
    if (!email.trim()) return;
    run(async () => {
      // sso: a verified company domain offers (or requires) its identity provider.
      const found = (await api.ssoDiscover(email.trim()).catch(() => null))?.sso ?? null;
      setSso(found);
      if (found && found.enforcement !== 'optional') return setStep('sso');
      if (!found && !passwordOn && linkOn) {
        await api.requestEmailSignIn({ email: email.trim(), platform: 'mobile', inviteToken: invite });
        setCode('');
        setResendAt(Date.now() + 30_000);
        return setStep('sent');
      }
      setStep('choose');
    });
  };

  const continueWithSso = () => run(async () => fromBrowser(await signInWithSso({ email: email.trim() })));

  const signInWithPassword = () =>
    run(async () => {
      const r = await actions.signIn(email.trim(), password);
      if (r) return setPending(r.pendingToken);
      router.replace(home as never);
    });

  const signInWithCode = () => run(async () => finish(await api.verifyEmailSignIn({ email: email.trim(), code, device: deviceLabel() })));

  const signUp = () =>
    run(async () => {
      await actions.signUp(email.trim(), password, name.trim(), invite);
      router.replace(home as never);
    });

  const back = (to: Step) => {
    setError(null);
    setClosed(false);
    setPassword('');
    setStep(to);
  };

  const EmailChip = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${email}, change email`}
      onPress={() => back('email')}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface, marginBottom: 16 }}
    >
      <Icon name="mail" size={16} />
      <Text style={{ flex: 1, fontWeight: '700' }} numberOfLines={1}>
        {email}
      </Text>
      <Text style={{ color: t.accentInk, fontWeight: '700' }}>Change</Text>
    </Pressable>
  );

  const Providers = (kind: 'signin' | 'continue') =>
    appleOn || providers?.google ? (
      <>
        <OrDivider />
        {appleOn ? <AppleButton native={nativeApple && !!providers?.appleNative} kind={kind} onPress={apple} /> : null}
        {providers?.google ? <GoogleButton title={kind === 'continue' ? 'Continue with Google' : 'Sign in with Google'} onPress={google} /> : null}
      </>
    ) : null;

  let body: React.ReactNode;
  if (askName) body = <NameStep onDone={() => router.replace(home as never)} />;
  else if (pending)
    body = (
      <TwoFactorPrompt
        pendingToken={pending}
        onCancel={() => (setPending(null), setPassword(''))}
        onSignedIn={async (token) => {
          await actions.acceptToken(token);
          router.replace(home as never);
        }}
      />
    );
  else if (step === 'email' && serverMissing())
    // No server yet: only the server box, so nothing is sent to the placeholder address.
    body = <ServerAddress onChanged={onServerChanged} />;
  else if (step === 'email')
    body = (
      <>
        <Text style={{ fontSize: 24, fontWeight: '900' }} accessibilityRole="header">
          Sign in
        </Text>
        <Text style={{ fontSize: 15, color: t.muted, marginTop: 4, marginBottom: 24 }}>Welcome back. Sign in to your team.</Text>
        <Field
          label="Email"
          value={email}
          onChangeText={setEmail}
          placeholder="you@company.com"
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          returnKeyType="next"
          onSubmitEditing={continueWithEmail}
        />
        <ErrorText>{error}</ErrorText>
        <Button title="Continue" onPress={continueWithEmail} loading={busy} disabled={!email.trim()} />
        {Providers('signin')}
        <View style={{ height: 12 }} />
        <Button kind="ghost" title="New here? Create an account" onPress={() => back('signup')} />
        <ServerAddress onChanged={onServerChanged} />
      </>
    );
  else if (step === 'sso' && sso)
    body = (
      <>
        <Text style={{ fontSize: 24, fontWeight: '900', marginBottom: 16 }} accessibilityRole="header">
          Sign in with SSO
        </Text>
        {EmailChip}
        <View style={{ flexDirection: 'row', gap: 10, padding: 12, borderRadius: 14, backgroundColor: t.accentSoft, marginBottom: 16 }}>
          <Icon name="shield" size={16} color={t.accentInk} />
          <Text style={{ flex: 1, lineHeight: 20 }}>
            <Text style={{ fontWeight: '700' }}>{sso.workspaceName}</Text> signs in with your company’s identity provider.
          </Text>
        </View>
        <ErrorText>{error}</ErrorText>
        <Button title="Continue with SSO" icon="shield" onPress={continueWithSso} loading={busy} />
        {sso.enforcement === 'members' ? <Button kind="ghost" title="Workspace owner? Sign in another way" onPress={() => back('choose')} /> : null}
      </>
    );
  else if (step === 'choose')
    body = (
      <>
        <Text style={{ fontSize: 24, fontWeight: '900', marginBottom: 16 }} accessibilityRole="header">
          Welcome back
        </Text>
        {EmailChip}
        {sso ? (
          <>
            <Button title={`Continue with ${sso.workspaceName} SSO`} icon="shield" onPress={continueWithSso} loading={busy} />
            {passwordOn || linkOn ? <OrDivider /> : null}
          </>
        ) : null}
        {passwordOn ? (
          <>
            <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoFocus autoComplete="current-password" onSubmitEditing={signInWithPassword} />
            <ErrorText>{error}</ErrorText>
            <Button title="Sign in" onPress={signInWithPassword} loading={busy} disabled={!password} />
            <Button kind="ghost" title="Forgot your password?" onPress={() => router.push(`/forgot-password?email=${encodeURIComponent(email.trim())}`)} />
          </>
        ) : null}
        {passwordOn && linkOn ? <OrDivider /> : null}
        {linkOn ? (
          <>
            <Button kind="secondary" icon="mail" title="Email me a sign-in code" onPress={sendLink} loading={busy && !passwordOn} />
            <Text style={{ color: t.muted, fontSize: 13, textAlign: 'center', marginTop: 8 }}>We’ll email you a 6-digit code (and a link). No password needed.</Text>
            {!passwordOn ? <ErrorText>{error}</ErrorText> : null}
          </>
        ) : null}
      </>
    );
  else if (step === 'sent')
    body = (
      <>
        <Text style={{ fontSize: 24, fontWeight: '900' }} accessibilityRole="header">
          Check your email
        </Text>
        <Text style={{ fontSize: 15, color: t.muted, marginTop: 4, marginBottom: 20, lineHeight: 21 }}>
          If {email.trim()} can sign in here, we just sent it a 6-digit code. Enter it below — it works once, for {EMAIL_SIGNIN_TTL_MINUTES} minutes. Opening the link in the email on this phone works too.
        </Text>
        <Field
          label="Sign-in code"
          value={code}
          onChangeText={setCode}
          autoFocus
          keyboardType="number-pad"
          textContentType="oneTimeCode"
          autoComplete="one-time-code"
          placeholder="123456"
          maxLength={8}
          onSubmitEditing={signInWithCode}
          style={{ fontSize: 22, letterSpacing: 6, textAlign: 'center' }}
        />
        <ErrorText>{error}</ErrorText>
        <Button title="Sign in" onPress={signInWithCode} loading={busy} disabled={code.replace(/\D/g, '').length < 6} />
        <View style={{ height: 8 }} />
        <Button
          kind="ghost"
          title={now < resendAt ? `Send a new code in ${Math.ceil((resendAt - now) / 1000)}s` : 'Send a new code'}
          disabled={busy || now < resendAt}
          onPress={sendLink}
        />
        <Button kind="ghost" title="Use a different email" onPress={() => back('email')} />
      </>
    );
  else
    body = (
      <>
        <Text style={{ fontSize: 24, fontWeight: '900' }} accessibilityRole="header">
          Create your account
        </Text>
        <Text style={{ fontSize: 15, color: t.muted, marginTop: 4, marginBottom: 24 }}>It takes a minute.</Text>
        <Field label="Your name" value={name} onChangeText={setName} placeholder="Ada Lovelace" autoComplete="name" />
        <Field label="Email" value={email} onChangeText={setEmail} placeholder="you@company.com" autoCapitalize="none" autoComplete="email" keyboardType="email-address" />
        {passwordOn ? (
          <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry placeholder="At least 8 characters" autoComplete="new-password" onSubmitEditing={signUp} />
        ) : null}
        {closed && error ? (
          <View
            accessibilityRole="alert"
            style={{ flexDirection: 'row', gap: 10, padding: 14, borderRadius: 14, backgroundColor: t.accentSoft, marginBottom: 14, alignItems: 'flex-start' }}
          >
            <Icon name="mail" size={18} color={t.accentText} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.accentText, fontWeight: '800', fontSize: 15 }}>Invite only for now</Text>
              <Text style={{ color: t.accentText, fontSize: 14, marginTop: 2, lineHeight: 20 }}>{error}</Text>
            </View>
          </View>
        ) : (
          <ErrorText>{error}</ErrorText>
        )}
        {passwordOn ? <Button title="Create account" onPress={signUp} loading={busy} /> : null}
        {linkOn ? (
          <>
            {passwordOn ? <View style={{ height: 10 }} /> : null}
            <Button kind={passwordOn ? 'secondary' : 'primary'} icon="mail" title="Sign up with an email code instead" onPress={sendLink} disabled={!email.trim()} />
          </>
        ) : null}
        {Providers('continue')}
        <View style={{ height: 12 }} />
        <Button kind="ghost" title="Already have an account? Sign in" onPress={() => back('email')} />
      </>
    );

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={{ backgroundColor: t.canvas, paddingTop: insets.top + 36, paddingBottom: 28, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.line }}>
        {/* Same readable column as the form below, so they line up on wide windows. */}
        <View style={[readable(), { paddingHorizontal: 24 }]}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <BrandMark size={46} />
            <Text style={{ color: t.text, fontSize: 30, fontWeight: '800', letterSpacing: -0.6 }}>Broken</Text>
          </View>
          <Text style={{ color: t.muted, fontSize: 16, marginTop: 14, lineHeight: 23 }}>See what needs you, decide together, get things done.</Text>
        </View>
      </View>
      <View style={{ flex: 1 }}>
        <FormScroll contentContainerStyle={{ padding: 24, paddingBottom: insets.bottom + 24, flexGrow: 1 }} keyboardShouldPersistTaps="handled">
          {joining ? (
            <View style={{ flexDirection: 'row', gap: 10, padding: 12, borderRadius: 14, backgroundColor: t.accentSoft, marginBottom: 20 }} accessibilityRole="text">
              <Icon name="users" size={16} color={t.accentText} />
              <Text style={{ flex: 1, lineHeight: 20 }}>
                You’re joining <Text style={{ fontWeight: '700' }}>{joining}</Text>. Sign in or create an account to accept the invitation.
              </Text>
            </View>
          ) : null}
          {body}
        </FormScroll>
      </View>
    </View>
  );
}
