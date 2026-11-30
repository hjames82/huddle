import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, Share, View } from 'react-native';
import { Text } from '../ui/Text';
import * as Clipboard from 'expo-clipboard';
import qrcode from 'qrcode-generator';
import type { AuthProviders, TwoFactorSetup as Setup } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { fonts, useTheme } from '../theme';
import { Button, ErrorText, Field } from './ui';

// ---------------------------------------------------------------- providers

let providersCache: Promise<AuthProviders> | null = null;
/** Forget the cached sign-in methods (after switching servers). */
export function resetProvidersCache() {
  providersCache = null;
}
/** Which sign-in methods the server offers (Google only when configured). */
export function useProviders(): AuthProviders | null {
  const [p, setP] = useState<AuthProviders | null>(null);
  useEffect(() => {
    providersCache ??= api.authProviders().catch(() => {
      providersCache = null;
      return { password: true, google: false };
    });
    let live = true;
    providersCache.then((r) => live && setP(r));
    return () => {
      live = false;
    };
  }, []);
  return p;
}

// ---------------------------------------------------------------- QR code

/** QR code from plain Views: one View per run of dark modules in a row. */
export function QrCode({ text, size = 200 }: { text: string; size?: number }) {
  const rows = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    const out: { r: number; c: number; len: number }[] = [];
    for (let r = 0; r < n; r++) {
      let c = 0;
      while (c < n) {
        if (!qr.isDark(r, c)) {
          c++;
          continue;
        }
        let len = 1;
        while (c + len < n && qr.isDark(r, c + len)) len++;
        out.push({ r, c, len });
        c += len;
      }
    }
    return { n, out };
  }, [text]);
  const cell = size / (rows.n + 4);
  return (
    <View accessibilityLabel="QR code for your authenticator app" style={{ width: size, height: size, backgroundColor: '#fff', borderRadius: 8 }}>
      {rows.out.map((m, i) => (
        <View key={i} style={{ position: 'absolute', left: (m.c + 2) * cell, top: (m.r + 2) * cell, width: m.len * cell + 0.5, height: cell + 0.5, backgroundColor: '#000' }} />
      ))}
    </View>
  );
}

// ---------------------------------------------------------------- 2FA sign-in step

export function TwoFactorPrompt({ pendingToken, onSignedIn, onCancel }: { pendingToken: string; onSignedIn: (token: string) => Promise<void>; onCancel: () => void }) {
  const t = useTheme();
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit() {
    setError(null);
    setBusy(true);
    try {
      const r = await api.verifyTwoFactor({ pendingToken, code });
      await onSignedIn(r.token);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }
  return (
    <View>
      <Text style={{ fontSize: 24, fontWeight: '900' }}>Two-factor authentication</Text>
      <Text style={{ fontSize: 15, color: t.muted, marginTop: 6, marginBottom: 20 }}>
        {recovery ? 'Enter one of the recovery codes you saved.' : 'Enter the 6-digit code from your authenticator app.'}
      </Text>
      <Field
        key={recovery ? 'r' : 'c'}
        label={recovery ? 'Recovery code' : 'Code'}
        value={code}
        onChangeText={setCode}
        autoFocus
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType={recovery ? 'default' : 'number-pad'}
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        placeholder={recovery ? 'xxxxx-xxxxx' : '123456'}
        onSubmitEditing={submit}
        style={{ fontSize: 20, letterSpacing: 2 }}
      />
      <ErrorText>{error}</ErrorText>
      <Button title="Verify" onPress={submit} loading={busy} disabled={!code.trim()} />
      <View style={{ height: 8 }} />
      <Button kind="ghost" title={recovery ? 'Use your authenticator app' : 'Lost your phone? Use a recovery code'} onPress={() => (setRecovery(!recovery), setCode(''), setError(null))} />
      <Button kind="ghost" title="Start over" onPress={onCancel} />
    </View>
  );
}

// ---------------------------------------------------------------- 2FA setup

export function RecoveryCodesView({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const t = useTheme();
  const text = codes.join('\n');
  return (
    <View>
      <Text style={{ color: t.text, fontSize: 15, marginBottom: 10 }}>
        Save these recovery codes somewhere safe. Each one signs you in once if you lose your phone.
      </Text>
      <View style={{ backgroundColor: t.surface, borderRadius: 14, padding: 14, flexDirection: 'row', flexWrap: 'wrap', marginBottom: 12 }}>
        {codes.map((c) => (
          <Text key={c} selectable style={{ width: '50%', color: t.text, fontFamily: fonts.mono, fontSize: 15, paddingVertical: 3 }}>
            {c}
          </Text>
        ))}
      </View>
      <View style={{ flexDirection: 'row', gap: 8, marginBottom: 10 }}>
        <Button kind="secondary" title="Copy" style={{ flex: 1 }} onPress={() => Clipboard.setStringAsync(text).then(() => Alert.alert('Copied'))} />
        <Button kind="secondary" title="Share" style={{ flex: 1 }} onPress={() => Share.share({ message: `Huddle recovery codes (each works once):\n${text}` })} />
      </View>
      <Button title="I’ve saved them" onPress={onDone} />
    </View>
  );
}

/** Turn on 2FA: scan (or copy the key), confirm a code, save recovery codes. */
export function TwoFactorSetupFlow({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const t = useTheme();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.startTwoFactorSetup().then(setSetup).catch((e) => setError(errorMessage(e)));
  }, []);
  async function confirm() {
    setError(null);
    setBusy(true);
    try {
      setCodes((await api.enableTwoFactor({ code })).recoveryCodes);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  if (codes) return <RecoveryCodesView codes={codes} onDone={onDone} />;
  return (
    <View>
      <Text style={{ color: t.muted, fontSize: 14, marginBottom: 12 }}>
        1. Install an authenticator app (Google Authenticator, 1Password, Authy…).{'\n'}2. Scan this code with it — or copy the key below into the app on this phone.
      </Text>
      <View style={{ alignItems: 'center', marginBottom: 12 }}>{setup ? <QrCode text={setup.otpauthUrl} /> : <View style={{ width: 200, height: 200, backgroundColor: t.surface, borderRadius: 8 }} />}</View>
      {setup ? (
        <Pressable onPress={() => Clipboard.setStringAsync(setup.secret).then(() => Alert.alert('Key copied', 'Paste it into your authenticator app.'))} style={{ alignItems: 'center', marginBottom: 14 }}>
          <Text selectable style={{ color: t.text, fontFamily: fonts.mono, fontSize: 14 }}>
            {setup.secret.replace(/(.{4})/g, '$1 ').trim()}
          </Text>
          <Text style={{ color: t.accentInk, fontSize: 13, marginTop: 4 }}>Tap to copy the key</Text>
        </Pressable>
      ) : null}
      <Field
        label="3. Enter the 6-digit code from the app"
        value={code}
        onChangeText={setCode}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        placeholder="123456"
        onSubmitEditing={confirm}
        style={{ fontSize: 20, letterSpacing: 2 }}
      />
      <ErrorText>{error}</ErrorText>
      <Button title="Turn on" onPress={confirm} loading={busy} disabled={!setup || !code.trim()} />
      {onCancel ? <Button kind="ghost" title="Cancel" onPress={onCancel} /> : null}
    </View>
  );
}

// ---------------------------------------------------------------- "confirm your email" notice

/** Shown until the account's email is confirmed; tap to resend the link. */
export function VerifyEmailNotice({ userEmail }: { userEmail?: string }) {
  const t = useTheme();
  const [unverified, setUnverified] = useState(false);
  const [sent, setSent] = useState(false);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    api.accountSecurity().then((r) => setUnverified(!r.security.emailVerified)).catch(() => {});
  }, [userEmail]);
  if (!unverified || hidden) return null;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => (sent ? setHidden(true) : api.sendVerificationEmail().finally(() => setSent(true)))}
      style={{ backgroundColor: t.warningBg, paddingVertical: 10, paddingHorizontal: 16 }}
    >
      <Text style={{ fontSize: 14, textAlign: 'center' }}>
        {sent ? `Sent! Check ${userEmail ?? 'your inbox'} for the link. (Tap to hide)` : 'Please confirm your email address. Tap to resend the link.'}
      </Text>
    </Pressable>
  );
}
