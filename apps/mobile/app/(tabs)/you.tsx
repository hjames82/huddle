import React, { useEffect, useState } from 'react';
import { Alert, ScrollView, Text, View } from 'react-native';
import { router } from 'expo-router';
import { CLEAR_AFTER_OPTIONS, clearAfterToDate, formatWhen, isAdmin, isDndActive, localTimeZone, type ClearAfter } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { Avatar, Button, Field, Row, SectionTitle, Segmented } from '../../src/components/ui';
import { useCommands } from '../../src/commands';

const STATUS_PRESETS = [
  { emoji: '📅', text: 'In a meeting' },
  { emoji: '🚌', text: 'Commuting' },
  { emoji: '🤒', text: 'Out sick' },
  { emoji: '🌴', text: 'On vacation' },
  { emoji: '🏠', text: 'Working remotely' },
];

export default function You() {
  const t = useTheme();
  const { state, actions } = useStore();
  const ws = state.workspace;
  const me = state.me;
  const [name, setName] = useState(state.user?.displayName ?? '');
  const [title, setTitle] = useState(me?.title ?? '');
  const [statusEmoji, setStatusEmoji] = useState(me?.statusEmoji ?? '');
  const [statusText, setStatusText] = useState(me?.statusText ?? '');
  const [busy, setBusy] = useState(false);
  const [clearAfter, setClearAfter] = useState<ClearAfter>('never');
  const cx = useCommands();

  useEffect(() => {
    setTitle(me?.title ?? '');
    setStatusEmoji(me?.statusEmoji ?? '');
    setStatusText(me?.statusText ?? '');
  }, [me?.userId, ws?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ws || !state.user) return null;

  async function save(over?: { statusEmoji: string; statusText: string }) {
    setBusy(true);
    try {
      if (name.trim() && name.trim() !== state.user!.displayName) {
        const { user } = await api.updateMe({ displayName: name.trim() });
        actions.dispatch({ type: 'user', user });
      }
      await api.updateMyMembership(ws!.id, { title });
      // Status goes through the status endpoint so it can clear itself later.
      const emoji = over?.statusEmoji ?? statusEmoji;
      const text = over?.statusText ?? statusText;
      if (emoji !== me?.statusEmoji || text !== me?.statusText || clearAfter !== 'never') {
        const expiresAt = clearAfterToDate(clearAfter, new Date(), localTimeZone())?.toISOString() ?? null;
        const { member } = await api.setStatus(ws!.id, { statusEmoji: emoji, statusText: text, expiresAt });
        actions.dispatch({ type: 'member', member });
      }
      await actions.refreshMembers();
    } catch (e) {
      Alert.alert('Could not save', errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function leave() {
    Alert.alert(`Leave ${ws!.name}?`, 'You’ll need a new invite to come back.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Leave',
        style: 'destructive',
        onPress: async () => {
          try {
            await api.leaveWorkspace(ws!.id);
            const list = await actions.refreshWorkspaces();
            await actions.selectWorkspace(list[0]?.id ?? null);
            router.replace('/');
          } catch (e) {
            Alert.alert('Could not leave', errorMessage(e));
          }
        },
      },
    ]);
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      <View style={{ alignItems: 'center', paddingTop: 20 }}>
        <Avatar name={state.user.displayName} size={72} online={!me?.manualAway} dnd={isDndActive(me, cx.now)} />
        <Text style={{ color: t.text, fontSize: 20, fontWeight: '700', marginTop: 10 }}>{state.user.displayName}</Text>
        <Text style={{ color: t.muted }}>{state.user.email}</Text>
        {statusEmoji || statusText ? <Text style={{ color: t.text, marginTop: 6 }}>{`${statusEmoji} ${statusText}`.trim()}</Text> : null}
        {me?.statusExpiresAt ? <Text style={{ color: t.muted, fontSize: 12 }}>Clears {formatWhen(me.statusExpiresAt)}</Text> : null}
      </View>

      <SectionTitle>Status</SectionTitle>
      <View style={{ paddingHorizontal: 12, marginBottom: 8 }}>
        <Text style={{ color: t.muted, fontSize: 13, marginBottom: 4 }}>Clear status after</Text>
        <Segmented value={clearAfter} onChange={setClearAfter} options={CLEAR_AFTER_OPTIONS.map((o) => ({ label: o.value === 'never' ? 'Never' : o.label, value: o.value }))} />
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, gap: 8 }}>
        {STATUS_PRESETS.map((p) => (
          <Button
            key={p.text}
            kind="secondary"
            title={`${p.emoji} ${p.text}`}
            style={{ height: 36 }}
            onPress={() => {
              setStatusEmoji(p.emoji);
              setStatusText(p.text);
              save({ statusEmoji: p.emoji, statusText: p.text });
            }}
          />
        ))}
        {statusEmoji || statusText ? (
          <Button
            kind="ghost"
            title="Clear status"
            style={{ height: 36 }}
            onPress={() => {
              setStatusEmoji('');
              setStatusText('');
              save({ statusEmoji: '', statusText: '' });
            }}
          />
        ) : null}
      </View>

      <View style={{ paddingHorizontal: 16 }}>
        <SectionTitle>Profile</SectionTitle>
        <Field label="Display name" value={name} onChangeText={setName} />
        <Field label={`Title in ${ws.name}`} value={title} onChangeText={setTitle} placeholder="e.g. Product designer" />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Field label="Emoji" value={statusEmoji} onChangeText={setStatusEmoji} style={{ width: 64, textAlign: 'center' }} />
          <View style={{ flex: 1 }}>
            <Field label="Status" value={statusText} onChangeText={setStatusText} placeholder="What are you up to?" />
          </View>
        </View>
        <Button title="Save" onPress={() => save()} loading={busy} />
      </View>

      <SectionTitle>Later & notifications</SectionTitle>
      <Row
        title="Drafts & sent"
        subtitle={cx.drafts.size || cx.scheduled.length ? `${cx.drafts.size} drafts · ${cx.scheduled.length} scheduled` : 'Unsent drafts, scheduled and sent messages'}
        onPress={() => router.push('/drafts')}
        right={<Text style={{ color: t.muted }}>›</Text>}
      />
      <Row
        title="Reminders"
        subtitle={(() => {
          const due = cx.reminders.filter((r) => r.status === 'fired').length;
          return due ? `${due} due` : 'Upcoming and past reminders';
        })()}
        onPress={() => router.push('/reminders')}
        right={<Text style={{ color: t.muted }}>›</Text>}
      />
      <Row
        title="Notifications & availability"
        subtitle={`${me?.manualAway ? 'Away' : 'Active'}${isDndActive(me, cx.now) ? ' · notifications paused' : ''}`}
        onPress={() => router.push('/availability')}
        right={<Text style={{ color: t.muted }}>›</Text>}
      />

      <SectionTitle>Workspace</SectionTitle>
      <Row title={ws.name} subtitle={`You are ${ws.role === 'admin' || ws.role === 'owner' ? 'an' : 'a'} ${ws.role}`} left={<Avatar name={ws.name} size={30} />} />
      {isAdmin(ws.role) ? <Row title="Admin settings" subtitle="Members, invites, policies and audit log" onPress={() => router.push('/admin')} right={<Text style={{ color: t.muted }}>›</Text>} /> : null}
      <Row title="Switch or add workspace" onPress={() => router.push('/workspaces')} right={<Text style={{ color: t.muted }}>›</Text>} />
      <Row title="Leave workspace" onPress={leave} />
      <View style={{ padding: 16 }}>
        <Button kind="secondary" title="Sign out" onPress={() => actions.signOut().then(() => router.replace('/sign-in'))} />
      </View>
    </ScrollView>
  );
}
