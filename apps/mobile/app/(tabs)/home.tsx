import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, SectionList, StyleSheet, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { buildSidebar, canCreateOrRequestChannel, canStartDirectMessage, isDndActive, type Channel } from '@huddle/shared';
import { api } from '../../src/api';
import { channelLabel, useStore } from '../../src/store';
import { useCommands } from '../../src/commands';
import { useTheme } from '../../src/theme';
import { usePeople } from '../../src/people';
import { useUnreadThreads } from '../../src/threads';
import { VerifyEmailNotice } from '../../src/components/AuthBits';
import { QuietHoursNotice, useAssignedCount } from '../../src/actions';
import { ConversationRow } from '../../src/components/ConversationRow';
import { WorkspaceIcon, WorkspaceSwitcher } from '../../src/components/WorkspaceSwitcher';
import { ActionSheet, Avatar, Icon, Notice, SectionHeader, Text, type IconName, type SheetAction } from '../../src/components/ui';

/** Number of saved ("Later") messages, refreshed whenever Home is shown. */
function useSavedCount(wid?: string) {
  const [n, setN] = useState<number | null>(null);
  useFocusEffect(
    useCallback(() => {
      if (!wid) return;
      let live = true;
      api
        .listSaved(wid)
        .then((r) => live && setN(r.items.length))
        .catch(() => {});
      return () => {
        live = false;
      };
    }, [wid]),
  );
  return n;
}

function Shortcut({ icon, title, detail, onPress, highlight }: { icon: IconName; title: string; detail: string; onPress: () => void; highlight?: boolean }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${detail}`}
      style={({ pressed }) => [s.card, { borderColor: t.border, backgroundColor: pressed ? t.surface : t.bg }]}
    >
      <Icon name={icon} size={20} color={t.text} />
      <Text style={{ fontSize: 14, fontWeight: '900' }}>{title}</Text>
      <Text style={{ fontSize: 12, color: highlight ? t.text : t.muted, fontWeight: highlight ? '700' : '400' }} numberOfLines={1}>
        {detail}
      </Text>
    </Pressable>
  );
}

export default function Home() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { state, actions } = useStore();
  const cx = useCommands();
  const people = usePeople();
  const { sidebar } = people;
  const [refreshing, setRefreshing] = useState(false);
  const [compose, setCompose] = useState(false);
  const [switcher, setSwitcher] = useState(false);
  const [viewMenu, setViewMenu] = useState(false);
  const [rowMenu, setRowMenu] = useState<{ channel: Channel; key: string } | null>(null);
  const [welcomeHidden, setWelcomeHidden] = useState(false);
  const ws = state.workspace;
  const me = state.me;
  const meId = state.user?.id;
  const unreadThreads = useUnreadThreads();
  const saved = useSavedCount(ws?.id);
  const assigned = useAssignedCount();

  // Starred, custom sections, Channels, DMs — synced with the web sidebar.
  const sections = useMemo(
    () =>
      buildSidebar(state.channels, sidebar, { label: (c) => channelLabel(c, state.members, meId) }).map((g) => ({
        ...g,
        data: g.collapsed ? [] : g.channels,
      })),
    [state.channels, state.members, meId, sidebar],
  );

  async function refresh() {
    setRefreshing(true);
    await Promise.all([actions.refreshChannels(), actions.refreshMembers()]).catch(() => {});
    setRefreshing(false);
  }

  function rowActions(): SheetAction[] {
    if (!rowMenu) return [];
    const { channel: c, key } = rowMenu;
    const isDm = c.kind === 'dm' || c.kind === 'group_dm';
    const fail = () => {};
    const custom = [...sidebar.sections].sort((a, b) => a.position - b.position);
    return [
      { label: key === 'starred' ? 'Unstar' : 'Star', icon: 'star', onPress: () => void people.setItem(c.id, { starred: key !== 'starred' }).catch(fail) },
      ...custom
        .filter((x) => x.id !== key)
        .map((x) => ({ label: `Move to ${x.name}`, icon: 'folder' as const, onPress: () => void people.setItem(c.id, { starred: false, sectionId: x.id }).catch(fail) })),
      ...(key !== 'channels' && key !== 'dms'
        ? [{ label: `Move to ${isDm ? 'Direct messages' : 'Channels'}`, icon: 'corner-up-left' as const, onPress: () => void people.setItem(c.id, { starred: false, sectionId: null }).catch(fail) }]
        : []),
      { label: 'Move to a new section…', icon: 'folder-plus', onPress: () => router.push(`/sidebar-sections?channel=${c.id}`) },
      ...(!isDm ? [{ label: 'Channel details', icon: 'info' as const, onPress: () => router.push(`/channel-info/${c.id}`) }] : []),
      // chan: mute / unmute from the sidebar (badges and notifications follow it)
      {
        label: c.muted ? 'Unmute' : 'Mute',
        icon: c.muted ? ('bell' as const) : ('bell-off' as const),
        onPress: () => {
          if (!ws) return;
          actions.dispatch({ type: 'channel', channel: { ...c, muted: !c.muted } });
          api.setChannelPrefs(ws.id, c.id, { muted: !c.muted }).then(
            (r) => r.channel && actions.dispatch({ type: 'channel', channel: r.channel }),
            () => actions.dispatch({ type: 'channel', channel: c }),
          );
        },
      },
    ];
  }

  if (!ws || !state.user) return null;
  const canCreate = canCreateOrRequestChannel(ws.role, ws.settings);
  const composeActions: SheetAction[] = [
    ...(canStartDirectMessage(ws.role, ws.settings) ? [{ label: 'New message', icon: 'edit' as const, onPress: () => router.push('/new-dm') }] : []),
    ...(canCreate ? [{ label: 'New channel', icon: 'hash' as const, onPress: () => router.push('/new-channel') }] : []),
    ...(ws.role !== 'guest' ? [{ label: 'Browse channels', icon: 'compass' as const, onPress: () => router.push('/browse') }] : []),
    ...(state.channels.some((c) => (c.unreadCount ?? 0) > 0 || (c.mentionCount ?? 0) > 0)
      ? [{ label: 'Mark all as read', icon: 'check-circle' as const, onPress: () => void api.markAllRead(ws.id).then(() => actions.refreshChannels()).catch(() => {}) }]
      : []),
  ];
  const draftCount = cx.drafts.size;
  const unreadConvos = state.channels.filter((c) => !c.muted && (c.unreadCount ?? 0) > 0).length; // chan
  const threadsOn = ws.settings.features.threads !== false;

  const header = (
    <View style={[s.header, { backgroundColor: t.frame, paddingTop: insets.top + 10 }]}>
      <View style={s.headRow}>
        <WorkspaceIcon name={ws.name} />
        <Pressable
          onPress={() => setSwitcher(true)}
          accessibilityRole="button"
          accessibilityLabel={`${ws.name}, switch workspace`}
          style={s.wsName}
          hitSlop={6}
        >
          <Text numberOfLines={1} style={{ color: t.onFrame, fontSize: 20, fontWeight: '900', flexShrink: 1 }}>
            {ws.name}
          </Text>
          <Icon name="chevron-down" size={16} color={t.onFrame} />
        </Pressable>
        <Pressable onPress={() => router.navigate('/you')} accessibilityRole="button" accessibilityLabel="You" hitSlop={8}>
          <Avatar name={state.user.displayName} url={state.user.avatarUrl} size={32} online={!me?.manualAway} dnd={isDndActive(me, cx.now)} ring={t.frame} />
        </Pressable>
      </View>
      <Pressable
        onPress={() => router.push('/search')}
        accessibilityRole="search"
        accessibilityLabel="Jump to or search"
        style={[s.jump, { backgroundColor: t.frameField }]}
      >
        <Icon name="search" size={16} color={t.onFrameMuted} />
        <Text style={{ color: t.onFrameMuted, fontSize: 15 }}>Jump to or search…</Text>
      </Pressable>
    </View>
  );

  const listHeader = (
    <View>
      {!state.connected ? (
        <View style={[s.offline, { backgroundColor: t.surface }]}>
          <Icon name="wifi-off" size={14} color={t.muted} />
          <Text style={{ color: t.muted, fontSize: 13 }}>Reconnecting…</Text>
        </View>
      ) : null}
      <VerifyEmailNotice userEmail={state.user.email} />
      <QuietHoursNotice />
      {ws.settings.welcomeMessage && !welcomeHidden ? (
        <Notice icon="smile" onPress={() => setWelcomeHidden(true)}>
          {ws.settings.welcomeMessage}
        </Notice>
      ) : null}
      <View style={s.cards}>
        <Shortcut
          icon="inbox"
          title="All unreads"
          detail={unreadConvos ? `${unreadConvos} ${unreadConvos === 1 ? 'conversation' : 'conversations'}` : 'All caught up'}
          highlight={unreadConvos > 0}
          onPress={() => router.push('/unreads')}
        />
        {threadsOn ? (
          <Shortcut
            icon="message-square"
            title="Threads"
            detail={unreadThreads ? `${unreadThreads} new` : 'Up to date'}
            highlight={unreadThreads > 0}
            onPress={() => router.push('/threads')}
          />
        ) : null}
        <Shortcut
          icon="check-circle"
          title="Assigned"
          detail={assigned ? `${assigned} open` : 'All clear'}
          highlight={!!assigned}
          onPress={() => router.push('/actions')}
        />
        <Shortcut
          icon="bookmark"
          title="Later"
          detail={saved === null ? 'Saved items' : saved ? `${saved} ${saved === 1 ? 'item' : 'items'}` : 'Nothing saved'}
          onPress={() => router.push('/later')}
        />
        <Shortcut
          icon="send"
          title="Drafts"
          detail={draftCount ? `${draftCount} ${draftCount === 1 ? 'draft' : 'drafts'}` : cx.scheduled.length ? `${cx.scheduled.length} scheduled` : 'No drafts'}
          onPress={() => router.push('/drafts')}
        />
      </View>
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      {header}
      <SectionList
        sections={sections}
        keyExtractor={(c, i) => `${c.id}-${i}`}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={t.accentInk} />}
        stickySectionHeadersEnabled={false}
        contentContainerStyle={{ paddingBottom: 96 }}
        ListHeaderComponent={listHeader}
        renderSectionHeader={({ section }) => (
          <SectionHeader
            collapsed={section.collapsed}
            onPress={() => people.toggleCollapsed(section.key, section.kind, section.collapsed).catch(() => {})}
            onLongPress={section.kind === 'custom' ? () => router.push('/sidebar-sections') : undefined}
            right={
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                {section.collapsed && section.unread > 0 ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: t.text }} /> : null}
                {section.key === sections[0]?.key ? (
                  <Pressable onPress={() => setViewMenu(true)} accessibilityRole="button" accessibilityLabel="Sort and filter conversations" hitSlop={10} style={s.secBtn}>
                    <Icon name="sliders" size={15} color={t.muted} />
                  </Pressable>
                ) : null}
              </View>
            }
          >
            {section.key === 'starred' ? '★ ' : ''}
            {section.title}
          </SectionHeader>
        )}
        renderSectionFooter={({ section }) =>
          section.collapsed || section.data.length > 0 ? null : (
            <Text style={{ color: t.muted, paddingHorizontal: 16, paddingVertical: 8, fontSize: 14 }}>
              {sidebar.unreadsOnly
                ? 'No unreads'
                : section.kind === 'custom'
                  ? 'Long-press a conversation to move it here.'
                  : section.key === 'channels'
                    ? 'No channels yet. Tap the pencil to browse or create one.'
                    : 'Tap the pencil to message someone.'}
            </Text>
          )
        }
        renderItem={({ item: c, section }) => (
          <ConversationRow channel={c} onPress={() => router.push(`/channel/${c.id}`)} onLongPress={() => setRowMenu({ channel: c, key: section.key })} />
        )}
      />
      {composeActions.length ? (
        <Pressable
          onPress={() => setCompose(true)}
          accessibilityRole="button"
          accessibilityLabel="New message"
          style={({ pressed }) => [s.fab, { backgroundColor: t.accent, opacity: pressed ? 0.9 : 1 }]}
        >
          <Icon name="edit-3" size={22} color="#FFFFFF" />
        </Pressable>
      ) : null}
      <ActionSheet visible={compose} onClose={() => setCompose(false)} actions={composeActions} />
      <WorkspaceSwitcher visible={switcher} onClose={() => setSwitcher(false)} />
      <ActionSheet
        visible={viewMenu}
        onClose={() => setViewMenu(false)}
        title="Show conversations"
        actions={[
          { label: 'Sort alphabetically', icon: 'type', checked: sidebar.sort === 'alpha', onPress: () => void people.setPrefs({ sort: 'alpha' }).catch(() => {}) },
          { label: 'Sort by recent activity', icon: 'clock', checked: sidebar.sort === 'recent', onPress: () => void people.setPrefs({ sort: 'recent' }).catch(() => {}) },
          { label: 'Unreads only', icon: 'filter', checked: sidebar.unreadsOnly, onPress: () => void people.setPrefs({ unreadsOnly: !sidebar.unreadsOnly }).catch(() => {}) },
          { label: 'Edit sections…', icon: 'layers', onPress: () => router.push('/sidebar-sections') },
        ]}
      />
      <ActionSheet
        visible={!!rowMenu}
        onClose={() => setRowMenu(null)}
        title={rowMenu ? (rowMenu.channel.kind === 'public' || rowMenu.channel.kind === 'private' ? `#${rowMenu.channel.name}` : channelLabel(rowMenu.channel, state.members, meId)) : undefined}
        actions={rowActions()}
      />
    </View>
  );
}

const s = StyleSheet.create({
  header: { paddingHorizontal: 16, paddingBottom: 14, gap: 12 },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  wsName: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 44 },
  jump: { height: 40, borderRadius: 10, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12 },
  cards: { flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 2 },
  card: { flex: 1, borderWidth: 1, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 12, gap: 6 },
  offline: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, padding: 6 },
  secBtn: { width: 32, height: 28, alignItems: 'center', justifyContent: 'center' },
  fab: {
    position: 'absolute',
    right: 16,
    bottom: 16,
    width: 56,
    height: 56,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
});
