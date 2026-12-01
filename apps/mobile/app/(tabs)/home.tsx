import React, { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, SectionList, StyleSheet, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { buildSidebar, canCreateOrRequestChannel, canStartDirectMessage, isDndActive, type Channel, type Member, type Message } from '@huddle/shared';
import { api } from '../../src/api';
import { channelLabel, useStore } from '../../src/store';
import { useCommands } from '../../src/commands';
import { useTheme } from '../../src/theme';
import { usePeople } from '../../src/people';
import { useUnreadThreads } from '../../src/threads';
import { VerifyEmailNotice } from '../../src/components/AuthBits';
import { QuietHoursNotice, useAssignedCount } from '../../src/actions';
import { ConversationRow, isDmChannel } from '../../src/components/ConversationRow';
import { useDmPreviews } from '../../src/dmPreviews';
import { plainText } from '../../src/notifications';
import { WorkspaceIcon, WorkspaceSwitcher } from '../../src/components/WorkspaceSwitcher';
import { TwoPane } from '../../src/layout/TwoPane';
import { useOpenDetail, useSelectedDetail } from '../../src/layout/panes';
import { clientMenuActions } from '../../src/components/ClientBits';
import { ActionSheet, Avatar, Icon, IconButton, JumpField, Notice, SectionHeader, TabHeader, Text, type IconName, type SheetAction } from '../../src/components/ui';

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

/** Shortcut pill above the list: icon, label and a count (hot when something is new). */
function Shortcut({ icon, title, count, detail, onPress, highlight }: { icon: IconName; title: string; count?: number | null; detail: string; onPress: () => void; highlight?: boolean }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${detail}`}
      style={({ pressed }) => [s.card, { borderColor: t.line, backgroundColor: pressed ? t.chip : t.bg }]}
    >
      <Icon name={icon} size={15} color={t.text} />
      <Text style={{ fontSize: 13, fontWeight: '700' }}>{title}</Text>
      {count ? (
        <View style={[s.count, { backgroundColor: highlight ? t.hotSoft : t.chip }]}>
          <Text style={{ fontSize: 11, fontWeight: '800', color: highlight ? t.hotText : t.muted }}>{count}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

/** Last message line for a person row. */
function dmLine(m: Message | null | undefined, c: Channel, members: Record<string, Member>, meId?: string) {
  if (!m) return m === null ? 'No messages yet' : null;
  const author = m.userId === meId ? 'You' : c.kind === 'group_dm' ? members[m.userId]?.displayName.split(' ')[0] : null;
  const text = plainText(m.body, members) || (m.attachments.length ? `Sent ${m.attachments.length === 1 ? 'a file' : `${m.attachments.length} files`}` : '');
  return `${author ? `${author}: ` : ''}${text}`;
}

/** Conversations tab: the list, with the open conversation beside it on wide windows. */
export default function Home() {
  return (
    <TwoPane paneKey="home" emptyTitle="No conversation open" emptyBody="Pick a space or a person on the left to read and reply here.">
      <ConversationList />
    </TwoPane>
  );
}

function ConversationList() {
  const t = useTheme();
  const openDetail = useOpenDetail();
  const selected = useSelectedDetail();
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
  const dmList = useMemo(() => state.channels.filter(isDmChannel), [state.channels]);
  const latest = useDmPreviews(dmList);

  // Starred, custom sections, Channels, DMs — synced with the web sidebar.
  const sections = useMemo(
    () =>
      buildSidebar(state.channels, sidebar, { label: (c) => channelLabel(c, state.members, meId) }).map((g) => ({
        ...g,
        // v2 names: channels are "Spaces", direct messages are "People".
        title: g.key === 'channels' ? 'Spaces' : g.key === 'dms' ? 'People' : g.title,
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
    ...clientMenuActions(ws.role, ws.settings), // clients: "New client channel", "Invite a client"
    ...(state.channels.some((c) => (c.unreadCount ?? 0) > 0 || (c.mentionCount ?? 0) > 0)
      ? [{ label: 'Mark all as read', icon: 'check-circle' as const, onPress: () => void api.markAllRead(ws.id).then(() => actions.refreshChannels()).catch(() => {}) }]
      : []),
  ];
  const draftCount = cx.drafts.size;
  const unreadConvos = state.channels.filter((c) => !c.muted && (c.unreadCount ?? 0) > 0).length; // chan
  const threadsOn = ws.settings.features.threads !== false;

  const header = (
    <TabHeader
      title="Conversations"
      eyebrow={
        <Pressable onPress={() => setSwitcher(true)} accessibilityRole="button" accessibilityLabel={`${ws.name}, switch workspace`} style={s.wsName} hitSlop={6}>
          <WorkspaceIcon name={ws.name} size={20} />
          <Text numberOfLines={1} style={{ color: t.muted, fontSize: 13, fontWeight: '700', flexShrink: 1 }}>
            {ws.name}
          </Text>
          <Icon name="chevron-down" size={14} color={t.muted} />
        </Pressable>
      }
      right={
        <>
          {composeActions.length ? <IconButton icon="edit" color={t.text} accessibilityLabel="New conversation" onPress={() => setCompose(true)} /> : null}
          <Pressable onPress={() => router.navigate('/you')} accessibilityRole="button" accessibilityLabel="You" hitSlop={8} style={{ marginLeft: 4 }}>
            <Avatar name={state.user.displayName} url={state.user.avatarUrl} size={34} online={!me?.manualAway} dnd={isDndActive(me, cx.now)} />
          </Pressable>
        </>
      }
    >
      <JumpField />
    </TabHeader>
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
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.cards}>
        <Shortcut icon="inbox" title="Unreads" count={unreadConvos} highlight detail={unreadConvos ? `${unreadConvos} ${unreadConvos === 1 ? 'conversation' : 'conversations'}` : 'All caught up'} onPress={() => router.push('/unreads')} />
        {threadsOn ? <Shortcut icon="message-square" title="Threads" count={unreadThreads} highlight detail={unreadThreads ? `${unreadThreads} new` : 'Up to date'} onPress={() => router.push('/threads')} /> : null}
        <Shortcut icon="check-square" title="Assigned" count={assigned} highlight detail={assigned ? `${assigned} open` : 'All clear'} onPress={() => router.push('/actions')} />
        <Shortcut icon="bookmark" title="Later" count={saved} detail={saved === null ? 'Saved items' : saved ? `${saved} ${saved === 1 ? 'item' : 'items'}` : 'Nothing saved'} onPress={() => router.push('/later')} />
        <Shortcut
          icon="send"
          title="Drafts"
          count={draftCount + cx.scheduled.length}
          detail={draftCount ? `${draftCount} ${draftCount === 1 ? 'draft' : 'drafts'}` : cx.scheduled.length ? `${cx.scheduled.length} scheduled` : 'No drafts'}
          onPress={() => router.push('/drafts')}
        />
        <Shortcut icon="message-circle" title="All DMs" detail="Direct messages, newest first" onPress={() => router.navigate('/dms')} />
        <Shortcut icon="users" title="Directory" detail="People and groups" onPress={() => router.push('/directory')} />
      </ScrollView>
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
        contentContainerStyle={{ paddingBottom: 32 }}
        ListHeaderComponent={listHeader}
        renderSectionHeader={({ section }) => (
          <SectionHeader
            collapsed={section.collapsed}
            onPress={() => people.toggleCollapsed(section.key, section.kind, section.collapsed).catch(() => {})}
            onLongPress={section.kind === 'custom' ? () => router.push('/sidebar-sections') : undefined}
            right={
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                {section.collapsed && section.unread > 0 ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: t.hot }} /> : null}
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
                    ? 'No spaces yet. Tap the pencil to browse or create one.'
                    : 'Tap the pencil to message someone.'}
            </Text>
          )
        }
        renderItem={({ item: c, section }) => (
          <ConversationRow
            channel={c}
            preview={isDmChannel(c) ? dmLine(latest(c), c, state.members, meId) : undefined}
            selected={selected ? selected.kind === 'channel' && selected.id === c.id : undefined}
            onPress={() => openDetail({ kind: 'channel', id: c.id })}
            onLongPress={() => setRowMenu({ channel: c, key: section.key })}
          />
        )}
      />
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
  wsName: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', minHeight: 24, marginBottom: 2 },
  cards: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingTop: 4, paddingBottom: 4 },
  card: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, borderWidth: 1, borderRadius: 18, paddingHorizontal: 12 },
  count: { minWidth: 20, height: 18, borderRadius: 9, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  offline: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, padding: 6 },
  secBtn: { width: 32, height: 28, alignItems: 'center', justifyContent: 'center' },
});
