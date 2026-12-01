import React, { useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { canInviteOrRequest, DND_PRESETS, formatWhen, isAdmin, isDndActive, THEMES } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme, useUiPrefs } from '../../src/theme';
import { useCommands } from '../../src/commands';
import { StatusSheet } from '../../src/components/StatusSheet';
import { WhenModal } from '../../src/components/CommandBits';
import { ActionSheet, Avatar, Icon, ListGroup, ListRow, Switch, Text } from '../../src/components/ui';
import { AskAiRow } from '../../src/mcp/AskAiRow';
import { CompletenessCard } from '../../src/components/ProfileExtras';
import { readable } from '../../src/layout/adaptive';

export default function You() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { prefs } = useUiPrefs();
  const { state, actions } = useStore();
  const cx = useCommands();
  const ws = state.workspace;
  const me = state.me;
  const user = state.user;
  const [statusOpen, setStatusOpen] = useState(false);
  const [pauseOpen, setPauseOpen] = useState(false);
  const [customPause, setCustomPause] = useState(false);
  if (!ws || !user) return null;

  const paused = isDndActive(me, cx.now);
  const snoozed = !!me?.dndUntil && new Date(me.dndUntil) > cx.now;
  const away = !!me?.manualAway;
  const hasStatus = !!(me?.statusEmoji || me?.statusText);

  const updateAvailability = async (b: Parameters<typeof api.updateAvailability>[1]) => {
    try {
      const { member } = await api.updateAvailability(ws.id, b);
      actions.dispatch({ type: 'member', member });
    } catch (e) {
      Alert.alert('Could not update', errorMessage(e));
    }
  };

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

  function signOut() {
    Alert.alert('Sign out of Broken?', undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void actions.signOut().then(() => router.replace('/sign-in')) },
    ]);
  }

  const dueReminders = cx.reminders.filter((r) => r.status === 'fired').length;
  const modeLabel = prefs.colorMode === 'system' ? 'System' : prefs.colorMode === 'dark' ? 'Dark' : 'Light';

  return (
    <View style={{ flex: 1, backgroundColor: t.canvas, paddingLeft: insets.left, paddingRight: insets.right }}>
      {/* Readable width: a centred column on wide windows (iPhone Duo inner display, landscape). */}
      <ScrollView contentContainerStyle={[{ paddingBottom: 32 }, readable()]}>
        <View style={[s.hero, { paddingTop: insets.top + 12 }]}>
          <Text accessibilityRole="header" style={{ color: t.text, fontSize: 30, lineHeight: 36, fontWeight: '800', letterSpacing: -0.6 }}>
            You
          </Text>
          <Pressable
            onPress={() => router.push('/edit-profile')}
            accessibilityRole="button"
            accessibilityLabel="Edit profile"
            style={({ pressed }) => [s.heroRow, { backgroundColor: pressed ? t.surface : t.card, borderColor: t.line }]}
          >
            <Avatar name={user.displayName} url={user.avatarUrl} size={60} online={!away} dnd={paused} ring={t.card} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: t.text, fontSize: 20, fontWeight: '800', letterSpacing: -0.3 }} numberOfLines={1}>
                {user.displayName}
              </Text>
              <Text style={{ color: t.muted, fontSize: 14, marginTop: 2 }} numberOfLines={1}>
                {away ? 'Away' : 'Active'}
                {me?.title ? ` · ${me.title}` : ''}
              </Text>
              <Text style={{ color: t.muted, fontSize: 12, marginTop: 2 }} numberOfLines={1}>
                {ws.name} · {ws.role === 'owner' ? 'Owner' : ws.role === 'admin' ? 'Admin' : ws.role === 'guest' ? 'Guest' : 'Member'}
              </Text>
            </View>
            <Icon name="chevron-right" size={20} color={t.faint} />
          </Pressable>
          <Pressable
            onPress={() => setStatusOpen(true)}
            accessibilityRole="button"
            accessibilityLabel={hasStatus ? `Status: ${me?.statusText}. Change status` : 'Update your status'}
            style={({ pressed }) => [s.status, { backgroundColor: pressed ? t.navActive : t.chip }]}
          >
            {me?.statusEmoji ? <Text style={{ fontSize: 18 }}>{me.statusEmoji}</Text> : <Icon name="smile" size={18} color={t.muted} />}
            <View style={{ flex: 1 }}>
              <Text style={{ color: hasStatus ? t.text : t.muted, fontSize: 15, fontWeight: hasStatus ? '600' : '400' }} numberOfLines={1}>
                {hasStatus ? me?.statusText || 'Status set' : 'Update your status'}
              </Text>
              {me?.statusExpiresAt ? <Text style={{ color: t.muted, fontSize: 12 }}>Clears {formatWhen(me.statusExpiresAt)}</Text> : null}
            </View>
          </Pressable>
        </View>

        <CompletenessCard />
        <ListGroup>
          <ListRow
            icon={paused ? 'bell-off' : 'bell'}
            title="Pause notifications"
            subtitle={snoozed ? `Paused until ${formatWhen(me!.dndUntil!, cx.now)}` : paused ? 'Paused by your schedule' : 'On'}
            onPress={() => setPauseOpen(true)}
            chevron
          />
          <ListRow
            icon="moon"
            title="Set yourself as away"
            subtitle={away ? 'Others see you as away' : 'Others see you as active'}
            onPress={() => updateAvailability({ manualAway: !away })}
            right={<Switch value={away} onValueChange={(v) => updateAvailability({ manualAway: v })} accessibilityLabel="Set yourself as away" />}
          />
        </ListGroup>

        <ListGroup title="Preferences">
          <ListRow icon="droplet" title="Appearance" value={`${THEMES[prefs.theme].label} · ${modeLabel}`} onPress={() => router.push('/appearance')} chevron />
          <ListRow icon="sliders" title="Notifications" subtitle="Mentions, keywords, push and email" onPress={() => router.push('/notifications')} chevron />
          <ListRow icon="clock" title="Notification schedule" subtitle="Quiet hours and availability" onPress={() => router.push('/availability')} chevron />
          <ListRow icon="layers" title="Conversation sections" onPress={() => router.push('/sidebar-sections')} chevron />
        </ListGroup>

        <ListGroup title="Your stuff">
          <AskAiRow />
          <ListRow icon="bell" title="Activity" subtitle="Mentions, thread replies and reminders" onPress={() => router.navigate('/activity')} chevron />
          <ListRow icon="bookmark" title="Later" subtitle="Saved messages" onPress={() => router.push('/later')} chevron />
          <ListRow
            icon="send"
            title="Drafts & sent"
            value={cx.drafts.size || cx.scheduled.length ? `${cx.drafts.size + cx.scheduled.length}` : undefined}
            onPress={() => router.push('/drafts')}
            chevron
          />
          <ListRow icon="check-circle" title="Reminders" value={dueReminders ? `${dueReminders} due` : undefined} onPress={() => router.push('/reminders')} chevron />
          <ListRow icon="file" title="Files" onPress={() => router.push('/files')} chevron />
          <ListRow icon="file-text" title="Canvases & lists" subtitle="Docs and trackers shared with you" onPress={() => router.push('/canvases')} chevron />
          <ListRow icon="grid" title="Apps" subtitle="Apps installed in this workspace" onPress={() => router.push('/apps')} chevron />
          <ListRow icon="zap" title="Workflows" subtitle="Shortcuts and forms waiting for you" onPress={() => router.push('/workflows')} chevron />
          <ListRow icon="users" title="People & groups" onPress={() => router.push('/directory')} chevron />
          {canInviteOrRequest(ws.role, ws.settings) ? <ListRow icon="user-plus" title="Invite people" onPress={() => router.push('/invite-people')} chevron /> : null}
        </ListGroup>

        <ListGroup title="Account">
          <ListRow icon="user" title="Edit profile" onPress={() => router.push('/edit-profile')} chevron />
          <ListRow icon="briefcase" title="Profile details" subtitle="About, working hours, manager, links, expertise" onPress={() => router.push('/profile-details')} chevron />
          <ListRow icon="shield" title="Account & security" subtitle="Email, password, two-factor, devices" onPress={() => router.push('/security')} chevron />
          <ListRow icon="archive" title="Your data" subtitle="Download your profile, messages and files" onPress={() => router.push('/my-data')} chevron />
          <ListRow icon="link" title="Connected apps" subtitle="Claude and other MCP apps" onPress={() => router.push('/connected-apps')} chevron />
          {isAdmin(ws.role) ? <ListRow icon="settings" title="Admin" subtitle={`Manage ${ws.name}`} onPress={() => router.push('/admin')} chevron /> : null}
          <ListRow icon="repeat" title="Switch or add workspace" onPress={() => router.push('/workspaces')} chevron />
        </ListGroup>

        <ListGroup>
          <ListRow icon="log-out" title={`Leave ${ws.name}`} onPress={leave} />
          <ListRow icon="power" title="Sign out" destructive onPress={signOut} />
        </ListGroup>
        <Text style={{ color: t.muted, fontSize: 12, textAlign: 'center', marginTop: 16 }}>Signed in as {user.email}</Text>
      </ScrollView>

      <StatusSheet visible={statusOpen} onClose={() => setStatusOpen(false)} />
      <ActionSheet
        visible={pauseOpen}
        onClose={() => setPauseOpen(false)}
        title="Pause notifications"
        actions={[
          ...(snoozed ? [{ label: 'Resume notifications', icon: 'bell' as const, onPress: () => void updateAvailability({ dndUntil: null }) }] : []),
          ...DND_PRESETS.map((p) => ({
            label: p.label === 'Until tomorrow' ? 'Until tomorrow' : `For ${p.label}`,
            icon: 'bell-off' as const,
            onPress: () => void updateAvailability({ dndUntil: p.until(new Date(), cx.tz).toISOString() }),
          })),
          { label: 'Custom…', icon: 'calendar', onPress: () => setTimeout(() => setCustomPause(true), 450) },
          { label: 'Notification schedule…', icon: 'clock', onPress: () => router.push('/availability') },
        ]}
      />
      <WhenModal
        visible={customPause}
        title="Pause notifications until…"
        confirmLabel="Pause"
        onPick={(d) => updateAvailability({ dndUntil: d.toISOString() })}
        onClose={() => setCustomPause(false)}
      />
    </View>
  );
}

const s = StyleSheet.create({
  hero: { paddingHorizontal: 16, paddingBottom: 4, gap: 12 },
  heroRow: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 14, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth },
  status: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 46, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 6 },
});
