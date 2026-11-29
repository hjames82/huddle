import React, { useLayoutEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, SectionList, Text, View } from 'react-native';
import { VerifyEmailNotice } from '../../src/components/AuthBits';
import { router, useNavigation } from 'expo-router';
import { buildSidebar, canCreateChannel, canStartDirectMessage, type Channel } from '@huddle/shared';
import { api } from '../../src/api';
import { channelLabel, useStore } from '../../src/store';
import { draftKey, useCommands } from '../../src/commands';
import { useTheme } from '../../src/theme';
import { ActionSheet, type SheetAction } from '../../src/components/ActionSheet';
import { usePeople } from '../../src/people';
import { Avatar, Badge, Empty, Row } from '../../src/components/ui';

export default function Home() {
  const t = useTheme();
  const nav = useNavigation();
  const { state, actions } = useStore();
  const cx = useCommands();
  const [refreshing, setRefreshing] = useState(false);
  const [menu, setMenu] = useState(false);
  const [viewMenu, setViewMenu] = useState(false);
  const [rowMenu, setRowMenu] = useState<{ channel: Channel; key: string } | null>(null);
  const people = usePeople();
  const { sidebar } = people;
  const [welcomeHidden, setWelcomeHidden] = useState(false);
  const ws = state.workspace;
  const meId = state.user?.id;

  useLayoutEffect(() => {
    nav.setOptions({
      headerRight: () => (
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Pressable onPress={() => setViewMenu(true)} style={{ paddingHorizontal: 10 }} accessibilityLabel="Sort and filter conversations">
            <Text style={{ color: t.accent, fontSize: 20 }}>⇅</Text>
          </Pressable>
          <Pressable onPress={() => setMenu(true)} style={{ paddingHorizontal: 16 }} accessibilityLabel="New">
            <Text style={{ color: t.accent, fontSize: 26 }}>＋</Text>
          </Pressable>
        </View>
      ),
    });
  }, [nav, t.accent]);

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
      { label: key === 'starred' ? 'Unstar' : 'Star', onPress: () => void people.setItem(c.id, { starred: key !== 'starred' }).catch(fail) },
      ...custom
        .filter((s) => s.id !== key)
        .map((s) => ({ label: `Move to ${s.name}`, onPress: () => void people.setItem(c.id, { starred: false, sectionId: s.id }).catch(fail) })),
      ...(key !== 'channels' && key !== 'dms'
        ? [{ label: `Move to ${isDm ? 'Direct messages' : 'Channels'}`, onPress: () => void people.setItem(c.id, { starred: false, sectionId: null }).catch(fail) }]
        : []),
      { label: 'Move to a new section…', onPress: () => router.push(`/sidebar-sections?channel=${c.id}`) },
    ];
  }

  if (!ws) return null;
  const menuActions = [
    ...(canCreateChannel(ws.role, 'public', ws.settings) || canCreateChannel(ws.role, 'private', ws.settings)
      ? [{ label: 'Create a channel', onPress: () => router.push('/new-channel') }]
      : []),
    ...(ws.role !== 'guest' ? [{ label: 'Browse channels', onPress: () => router.push('/browse') }] : []),
    ...(canStartDirectMessage(ws.role, ws.settings) ? [{ label: 'New direct message', onPress: () => router.push('/new-dm') }] : []),
    ...(state.channels.some((c) => (c.unreadCount ?? 0) > 0 || (c.mentionCount ?? 0) > 0)
      ? [{ label: 'Mark all as read', onPress: () => void api.markAllRead(ws.id).then(() => actions.refreshChannels()).catch(() => {}) }]
      : []),
  ];

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      {!state.connected ? (
        <View style={{ backgroundColor: t.surface, padding: 6 }}>
          <Text style={{ color: t.muted, textAlign: 'center', fontSize: 12 }}>Reconnecting…</Text>
        </View>
      ) : null}
      <VerifyEmailNotice userEmail={state.user?.email} />
      <SectionList
        sections={sections}
        keyExtractor={(c, i) => `${c.id}-${i}`}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={t.accent} />}
        stickySectionHeadersEnabled={false}
        ListHeaderComponent={
          ws.settings.welcomeMessage && !welcomeHidden ? (
            <Pressable onPress={() => setWelcomeHidden(true)} style={{ margin: 12, padding: 14, borderRadius: 12, backgroundColor: t.accentSoft }}>
              <Text style={{ color: t.text }}>{ws.settings.welcomeMessage}</Text>
              <Text style={{ color: t.muted, fontSize: 12, marginTop: 6 }}>Tap to dismiss</Text>
            </Pressable>
          ) : undefined
        }
        renderSectionHeader={({ section }) => (
          <Pressable
            onPress={() => people.toggleCollapsed(section.key, section.kind, section.collapsed).catch(() => {})}
            onLongPress={section.kind === 'custom' ? () => router.push('/sidebar-sections') : undefined}
            accessibilityRole="button"
            accessibilityState={{ expanded: !section.collapsed }}
            style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 18, paddingBottom: 4 }}
          >
            <Text style={{ color: t.muted, fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6 }}>
              {section.collapsed ? '▸ ' : '▾ '}
              {section.key === 'starred' ? '★ ' : ''}
              {section.title}
            </Text>
            {section.collapsed && section.unread > 0 ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: t.accent, marginLeft: 6 }} /> : null}
          </Pressable>
        )}
        renderSectionFooter={({ section }) =>
          section.collapsed ? null : section.data.length === 0 ? (
            <Text style={{ color: t.muted, paddingHorizontal: 16, paddingVertical: 8 }}>
              {sidebar.unreadsOnly
                ? 'No unreads'
                : section.kind === 'custom'
                  ? 'Long-press a conversation to move it here.'
                  : section.key === 'channels'
                    ? 'No channels yet — tap ＋ to browse or create one.'
                    : 'Tap ＋ to message someone.'}
            </Text>
          ) : null
        }
        renderItem={({ item: c }) => {
          const isDm = c.kind === 'dm' || c.kind === 'group_dm';
          const other = isDm ? (c.memberIds ?? []).find((id) => id !== meId) : undefined;
          const unread = (c.unreadCount ?? 0) > 0 && !c.muted;
          const label = channelLabel(c, state.members, meId);
          return (
            <Row
              title={isDm ? label : c.name}
              bold={unread}
              subtitle={!isDm && c.topic ? c.topic : undefined}
              left={
                isDm ? (
                  (() => {
                    const p = c.kind === 'dm' && other ? cx.presence(other, !!state.online[other]) : null;
                    return <Avatar name={label} size={30} url={c.kind === 'dm' && other ? state.members[other]?.avatarUrl : undefined} online={p && !p.bot ? p.active : undefined} dnd={p?.dnd} />;
                  })()
                ) : (
                  <View style={{ width: 30, alignItems: 'center' }}>
                    <Text style={{ color: t.muted, fontSize: 18 }}>{c.kind === 'private' ? '🔒' : '#'}</Text>
                  </View>
                )
              }
              right={
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  {cx.drafts.has(draftKey(c.id)) ? <Text style={{ color: t.muted }} accessibilityLabel="Draft">✎</Text> : null}
                  {c.muted ? <Text style={{ color: t.muted }}>🔕</Text> : null}
                  <Badge count={c.muted ? 0 : (c.mentionCount ?? 0) || 0} strong />
                  {!c.mentionCount && unread ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: t.accent }} /> : null}
                </View>
              }
              onPress={() => router.push(`/channel/${c.id}`)}
              onLongPress={() => setRowMenu({ channel: c, key: sections.find((g) => g.channels.some((x) => x.id === c.id))?.key ?? '' })}
            />
          );
        }}
        ListEmptyComponent={<Empty title="Loading…" />}
      />
      <ActionSheet visible={menu} onClose={() => setMenu(false)} actions={menuActions} />
      <ActionSheet
        visible={viewMenu}
        onClose={() => setViewMenu(false)}
        title="Show conversations"
        actions={[
          { label: `${sidebar.sort === 'alpha' ? '✓ ' : ''}Sort alphabetically`, onPress: () => void people.setPrefs({ sort: 'alpha' }).catch(() => {}) },
          { label: `${sidebar.sort === 'recent' ? '✓ ' : ''}Sort by recent activity`, onPress: () => void people.setPrefs({ sort: 'recent' }).catch(() => {}) },
          { label: `${sidebar.unreadsOnly ? '✓ ' : ''}Show unreads only`, onPress: () => void people.setPrefs({ unreadsOnly: !sidebar.unreadsOnly }).catch(() => {}) },
          { label: 'Edit sections…', onPress: () => router.push('/sidebar-sections') },
        ]}
      />
      <ActionSheet visible={!!rowMenu} onClose={() => setRowMenu(null)} title={rowMenu ? channelLabel(rowMenu.channel, state.members, meId) : undefined} actions={rowActions()} />
    </View>
  );
}
