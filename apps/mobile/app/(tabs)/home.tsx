import React, { useLayoutEffect, useMemo, useState } from 'react';
import { Pressable, RefreshControl, SectionList, Text, View } from 'react-native';
import { router, useNavigation } from 'expo-router';
import { canCreateChannel, canStartDirectMessage, type Channel } from '@huddle/shared';
import { api } from '../../src/api';
import { channelLabel, useStore } from '../../src/store';
import { draftKey, useCommands } from '../../src/commands';
import { useTheme } from '../../src/theme';
import { ActionSheet } from '../../src/components/ActionSheet';
import { Avatar, Badge, Empty, Row } from '../../src/components/ui';

export default function Home() {
  const t = useTheme();
  const nav = useNavigation();
  const { state, actions } = useStore();
  const cx = useCommands();
  const [refreshing, setRefreshing] = useState(false);
  const [menu, setMenu] = useState(false);
  const [welcomeHidden, setWelcomeHidden] = useState(false);
  const ws = state.workspace;
  const meId = state.user?.id;

  useLayoutEffect(() => {
    nav.setOptions({
      headerRight: () => (
        <Pressable onPress={() => setMenu(true)} style={{ paddingHorizontal: 16 }} accessibilityLabel="New">
          <Text style={{ color: t.accent, fontSize: 26 }}>＋</Text>
        </Pressable>
      ),
    });
  }, [nav, t.accent]);

  const sections = useMemo(() => {
    const sort = (a: Channel, b: Channel) => channelLabel(a, state.members, meId).localeCompare(channelLabel(b, state.members, meId));
    const chans = state.channels.filter((c) => c.kind === 'public' || c.kind === 'private').sort(sort);
    const dms = state.channels.filter((c) => c.kind === 'dm' || c.kind === 'group_dm').sort(sort);
    const unread = [...chans, ...dms].filter((c) => !c.muted && ((c.unreadCount ?? 0) > 0 || (c.mentionCount ?? 0) > 0));
    return [
      ...(unread.length ? [{ title: 'Unread', data: unread }] : []),
      { title: 'Channels', data: chans },
      { title: 'Direct messages', data: dms },
    ];
  }, [state.channels, state.members, meId]);

  async function refresh() {
    setRefreshing(true);
    await Promise.all([actions.refreshChannels(), actions.refreshMembers()]).catch(() => {});
    setRefreshing(false);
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
          <Text style={{ color: t.muted, fontSize: 12, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6, paddingHorizontal: 16, paddingTop: 18, paddingBottom: 4 }}>
            {section.title}
          </Text>
        )}
        renderSectionFooter={({ section }) =>
          section.data.length === 0 ? (
            <Text style={{ color: t.muted, paddingHorizontal: 16, paddingVertical: 8 }}>
              {section.title === 'Channels' ? 'No channels yet — tap ＋ to browse or create one.' : 'Tap ＋ to message someone.'}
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
                    return <Avatar name={label} size={30} online={p && !p.bot ? p.active : undefined} dnd={p?.dnd} />;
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
            />
          );
        }}
        ListEmptyComponent={<Empty title="Loading…" />}
      />
      <ActionSheet visible={menu} onClose={() => setMenu(false)} actions={menuActions} />
    </View>
  );
}
