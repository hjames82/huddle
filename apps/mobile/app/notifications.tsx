import React, { useEffect, useState } from 'react';
import { Alert, View } from 'react-native';
import { Switch } from '../src/ui/primitives';
import { Text } from '../src/ui/Text';
import { router } from 'expo-router';
import { EMAIL_FREQUENCIES, isDndActive, normalizeKeywords, type EmailFrequency, type NotifyLevel } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { channelLabel, useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { useNotify } from '../src/notify';
import { Button, Field, Row, SectionTitle, Segmented } from '../src/components/ui';
import { FormScroll } from '../src/ui/keyboard';

const LEVEL_OPTIONS: { label: string; value: NotifyLevel }[] = [
  { label: 'Everything', value: 'all' },
  { label: 'Mentions & DMs', value: 'mentions' },
  { label: 'Nothing', value: 'none' },
];
const OVERRIDE: Record<string, string> = { default: 'Default', all: 'Everything', mentions: 'Mentions', none: 'Nothing' };

/** Notification preferences for the selected workspace. */
export default function NotificationsScreen() {
  const t = useTheme();
  const { state, actions } = useStore();
  const { prefs, push, registration, update, registerDevice } = useNotify();
  const [keywords, setKeywords] = useState(prefs.keywords.join(', '));
  const [busy, setBusy] = useState(false);
  useEffect(() => setKeywords(prefs.keywords.join(', ')), [prefs.keywords]);
  const ws = state.workspace;
  if (!ws) return null;

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      Alert.alert('Could not save', errorMessage(e));
    }
  };
  const overrides = state.channels.filter((c) => (c.notify && c.notify !== 'default') || c.muted);
  const name = (id: string) => {
    const c = state.channels.find((x) => x.id === id)!;
    const l = channelLabel(c, state.members, state.user?.id);
    return c.kind === 'public' || c.kind === 'private' ? `#${l}` : l;
  };
  const keywordsDirty = normalizeKeywords(keywords).join(',') !== prefs.keywords.join(',');

  const pushHint =
    registration === 'registered'
      ? 'This phone is set up for push notifications.'
      : registration === 'not-configured'
        ? 'Push isn’t set up for this build of the app (no EAS project id — see the mobile README). You still get banners while the app is open.'
        : registration === 'denied'
          ? 'Notifications are turned off for Broken in your phone’s settings.'
          : registration === 'failed'
            ? 'Couldn’t register this phone for push (simulators, Expo Go on Android and builds signed by a free Apple team can’t receive push).'
            : 'Get notified when the app is closed.';

  async function test() {
    setBusy(true);
    try {
      const r = await api.sendTestNotification(ws!.id);
      Alert.alert(
        'Test sent',
        `${r.mobile ? `Pushed to ${r.mobile} phone${r.mobile === 1 ? '' : 's'}. ` : 'No phones are registered for push. '}${r.web ? `Sent to ${r.web} browser${r.web === 1 ? '' : 's'}. ` : ''}${r.paused ? 'Your notifications are paused right now, so real ones would wait.' : ''}`,
      );
    } catch (e) {
      Alert.alert('Could not send', errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const SwitchRow = ({ title, help, value, onChange, disabled }: { title: string; help: string; value: boolean; onChange: (v: boolean) => void; disabled?: boolean }) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 12 }}>
      <View style={{ flex: 1, paddingRight: 12 }}>
        <Text style={{ fontSize: 16, fontWeight: '700' }}>{title}</Text>
        <Text style={{ color: t.muted, fontSize: 13, lineHeight: 18, marginTop: 2 }}>{help}</Text>
      </View>
      <Switch value={value} onValueChange={onChange} disabled={disabled} accessibilityLabel={title} />
    </View>
  );

  return (
    <FormScroll style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      {isDndActive(state.me) ? (
        <Row icon="bell-off" iconColor={t.accentInk} title="Notifications are paused" subtitle="Tap to resume or change your schedule" onPress={() => router.push('/availability')} />
      ) : null}

      <SectionTitle>Notify me about</SectionTitle>
      <View style={{ paddingHorizontal: 16 }}>
        <Segmented<NotifyLevel> value={prefs.level} onChange={(level) => run(() => update({ level }))} options={LEVEL_OPTIONS} />
        <Text style={{ color: t.muted, fontSize: 13, lineHeight: 18, marginTop: 8 }}>
          {prefs.level === 'all'
            ? 'Every new message in your channels, plus DMs, mentions and keywords.'
            : prefs.level === 'mentions'
              ? 'Direct messages, @mentions and your keywords. Recommended.'
              : 'No notifications, except conversations you set to notify below.'}
        </Text>
      </View>
      <SwitchRow title="Thread replies" help="Replies in threads you follow" value={prefs.threadReplies} onChange={(v) => run(() => update({ threadReplies: v }))} />

      <SectionTitle>My keywords</SectionTitle>
      <View style={{ paddingHorizontal: 16 }}>
        <Field value={keywords} onChangeText={setKeywords} placeholder="e.g. deploy, outage" autoCapitalize="none" hint="Notify me and highlight these words. Separate with commas." />
        {keywordsDirty ? <Button kind="secondary" title="Save keywords" onPress={() => run(() => update({ keywords: normalizeKeywords(keywords) }))} /> : null}
      </View>

      <SectionTitle>How you're notified</SectionTitle>
      <SwitchRow title="Push notifications" help={pushHint} value={prefs.mobilePush} onChange={(v) => run(async () => (await update({ mobilePush: v }), v && (await registerDevice())))} />
      <SwitchRow title="Sounds" help="Play a sound with notifications" value={prefs.sounds} onChange={(v) => run(() => update({ sounds: v }))} />
      <View style={{ paddingHorizontal: 16, paddingTop: 6 }}>
        <Text style={{ fontSize: 16, fontWeight: '700', marginBottom: 8 }}>Email me about missed messages</Text>
        <Segmented<EmailFrequency>
          value={prefs.email}
          onChange={(email) => run(() => update({ email }))}
          options={EMAIL_FREQUENCIES.map((f) => ({ value: f.value, label: f.value === '15m' ? '15 min' : f.value === '1h' ? '1 hour' : f.value === 'daily' ? 'Daily' : 'Never' }))}
        />
        <Text style={{ color: t.muted, fontSize: 13, lineHeight: 18, marginTop: 8 }}>
          One email with your unread DMs and mentions, after you've been away that long.
          {push && !push.emailConfigured ? ' Email delivery isn’t set up on this server yet.' : ''}
        </Text>
      </View>

      <SectionTitle>Conversations with their own settings</SectionTitle>
      {overrides.length === 0 ? (
        <Text style={{ color: t.muted, fontSize: 13, paddingHorizontal: 16 }}>Every conversation follows your default. Change one from its details screen.</Text>
      ) : (
        overrides.map((c) => (
          <Row
            key={c.id}
            title={name(c.id)}
            subtitle={`${OVERRIDE[c.notify ?? 'default']}${c.muted ? ' · muted' : ''}`}
            onPress={() => router.push(`/channel-info/${c.id}`)}
            right={
              <Button
                kind="ghost"
                size="sm"
                title="Reset"
                onPress={() =>
                  run(async () => {
                    const r = await api.setChannelPrefs(ws.id, c.id, { notify: 'default', muted: false });
                    if (r.channel) actions.dispatch({ type: 'channel', channel: r.channel });
                  })
                }
              />
            }
          />
        ))
      )}

      <View style={{ padding: 16 }}>
        <Button kind="secondary" icon="bell" title={busy ? 'Sending…' : 'Send test notification'} onPress={test} />
      </View>
    </FormScroll>
  );
}
