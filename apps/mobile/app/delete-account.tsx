import React, { useEffect, useState } from 'react';
import { Alert, View } from 'react-native';
import { router } from 'expo-router';
import { DELETE_ACCOUNT_CONFIRM, type AccountDeletionPreview } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { Text } from '../src/ui/Text';
import { Button, ErrorText, Field, Notice, Row, SectionTitle, SwitchRow } from '../src/components/ui';
import { FormScroll } from '../src/ui/keyboard';

/**
 * You → Account & security → Delete account (App Store 5.1.1(v), Google Play account deletion).
 * Same flow as the web app: the server says how to confirm and which workspaces need a decision.
 */
export default function DeleteAccount() {
  const t = useTheme();
  const { actions } = useStore();
  const [preview, setPreview] = useState<AccountDeletionPreview | null>(null);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .accountDeletionPreview()
      .then((r) => setPreview(r.preview))
      .catch((e) => setError(errorMessage(e)));
  }, []);

  if (!preview) return <View style={{ flex: 1, backgroundColor: t.bg, padding: 16 }}>{error ? <ErrorText>{error}</ErrorText> : null}</View>;

  const needs = preview.requires;
  const sole = preview.soleOwnerWorkspaces;
  const ready =
    !preview.blocked &&
    sole.every((w) => chosen.has(w.id) && !w.legalHold) &&
    typed.trim().toUpperCase() === DELETE_ACCOUNT_CONFIRM &&
    (!needs.password || !!password) &&
    (!needs.twoFactor || !!code.trim()) &&
    (!needs.emailCode || !!emailCode.trim());

  async function sendCode() {
    setError(null);
    try {
      setCodeSentTo((await api.requestAccountDeletionCode()).email);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function finish() {
    setError(null);
    setBusy(true);
    try {
      const r = await api.deleteAccount({
        confirm: DELETE_ACCOUNT_CONFIRM,
        password: needs.password ? password : undefined,
        code: needs.twoFactor ? code.trim() : undefined,
        emailCode: needs.emailCode ? emailCode.trim() : undefined,
        deleteWorkspaceIds: [...chosen],
      });
      await actions.signOut().catch(() => {});
      router.replace('/sign-in');
      Alert.alert(
        'Your account was deleted',
        r.mode === 'anonymised'
          ? 'Some messages you wrote are under a legal hold set by a workspace, so they are kept without your name while the hold lasts. We sent a confirmation to your email.'
          : 'Your account and personal details were deleted, and you were signed out everywhere. We sent a confirmation to your email.',
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  // Native confirmation before the irreversible step.
  const confirm = () =>
    Alert.alert('Delete your account?', 'This permanently deletes your Broken account. It can’t be undone.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete account', style: 'destructive', onPress: finish },
    ]);

  const p = { paddingHorizontal: 16 };
  const body = { color: t.text, fontSize: 15, lineHeight: 22 };

  return (
    <FormScroll style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <View style={[p, { paddingTop: 16, gap: 8 }]}>
        <Text style={[body, { fontWeight: '700' }]}>Deleting your account ({preview.email}):</Text>
        <Text style={body}>• signs you out on every device and stops notifications to them</Text>
        <Text style={body}>• deletes your profile, photo, email address, sign-in methods, two-factor settings, API tokens and connected apps</Text>
        <Text style={body}>• removes you from every workspace, with your drafts, reminders, saved items and preferences</Text>
        <Text style={body}>• keeps messages and files you shared with others in their conversations, shown as from “Deleted user”</Text>
      </View>
      <Row icon="download" title="Download your data first" subtitle="Export your messages and files" onPress={() => router.push('/my-data')} chevron />

      {preview.blocked ? (
        <View style={[p, { paddingTop: 8 }]}>
          <ErrorText>{preview.blocked}</ErrorText>
        </View>
      ) : null}
      {preview.legalHold ? (
        <View style={[p, { paddingTop: 8 }]}>
          <Notice tone="warning" icon="alert-triangle">
            A workspace you belong to has placed some of your messages under a legal hold. Your account is deleted and your name removed, but the held messages are kept until the hold is released.
          </Notice>
        </View>
      ) : null}

      {sole.length ? (
        <>
          <SectionTitle>{sole.length === 1 ? 'Workspace you own' : 'Workspaces you own'}</SectionTitle>
          <Text style={[body, p, { color: t.muted, fontSize: 14, marginBottom: 6 }]}>
            You’re the only owner. To keep {sole.length === 1 ? 'it' : 'them'} for your team, make someone else an owner in Admin → Members first. Otherwise turn on deleting{' '}
            {sole.length === 1 ? 'it' : 'each one'} with your account, along with all its messages and files.
          </Text>
          {sole.map((w) => (
            <SwitchRow
              key={w.id}
              title={`Delete ${w.name}`}
              subtitle={
                w.legalHold
                  ? 'Under legal hold, so it can’t be deleted. Make someone else an owner first.'
                  : [w.otherMembers ? `${w.otherMembers} other ${w.otherMembers === 1 ? 'person' : 'people'} will lose access` : 'Only you are in it', w.paidPlan ? 'its paid plan is cancelled' : '']
                      .filter(Boolean)
                      .join(' · ')
              }
              value={chosen.has(w.id)}
              disabled={w.legalHold}
              onValueChange={(v) => {
                const next = new Set(chosen);
                if (v) next.add(w.id);
                else next.delete(w.id);
                setChosen(next);
              }}
            />
          ))}
        </>
      ) : null}

      <SectionTitle>Confirm it’s you</SectionTitle>
      <View style={p}>
        {needs.password ? <Field label="Your password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" /> : null}
        {needs.twoFactor ? (
          <Field label="Two-factor code (or a recovery code)" value={code} onChangeText={setCode} autoCapitalize="none" autoCorrect={false} textContentType="oneTimeCode" />
        ) : null}
        {needs.emailCode ? (
          <>
            <Text style={[body, { color: t.muted, fontSize: 14, marginBottom: 8 }]}>
              {codeSentTo ? `We emailed a 6-digit code to ${codeSentTo}.` : 'You don’t sign in with a password, so we’ll email you a code to confirm.'}
            </Text>
            <Button kind="secondary" size="sm" title={codeSentTo ? 'Send again' : 'Email me a code'} onPress={sendCode} style={{ marginBottom: 12, alignSelf: 'flex-start' }} />
            <Field label="Code from the email" value={emailCode} onChangeText={setEmailCode} keyboardType="number-pad" textContentType="oneTimeCode" maxLength={8} />
          </>
        ) : null}
        <Field label={`Type ${DELETE_ACCOUNT_CONFIRM} to confirm`} value={typed} onChangeText={setTyped} autoCapitalize="characters" autoCorrect={false} />
        <ErrorText>{error}</ErrorText>
        <Button kind="danger" title="Delete my account" loading={busy} disabled={!ready} onPress={confirm} />
        <Button kind="ghost" title="Cancel" onPress={() => router.back()} style={{ marginTop: 8 }} />
      </View>
    </FormScroll>
  );
}
