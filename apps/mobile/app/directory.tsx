import React, { useLayoutEffect, useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';
import { Text } from '../src/ui/Text';
import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { canManageUserGroups } from '@huddle/shared';
import { useStore } from '../src/store';
import { usePeople } from '../src/people';
import { useTheme } from '../src/theme';
import { Avatar, Empty, Icon, IconButton, Row, SearchField, Segmented } from '../src/components/ui';
import { memberSubtitle } from '../src/components/PeopleUI';

/** People & user groups directory. */
export default function Directory() {
  const t = useTheme();
  const nav = useNavigation();
  const params = useLocalSearchParams<{ tab?: string }>();
  const { state } = useStore();
  const { groups } = usePeople();
  const [tab, setTab] = useState<'people' | 'groups'>(params.tab === 'groups' ? 'groups' : 'people');
  const [q, setQ] = useState('');
  const ws = state.workspace;
  const canManage = !!ws && canManageUserGroups(ws.role, ws.settings);

  useLayoutEffect(() => {
    nav.setOptions({
      headerRight: () =>
        tab === 'groups' && canManage ? (
          <IconButton icon="plus" tone="frame" accessibilityLabel="New group" onPress={() => router.push('/group-edit')} />
        ) : null,
    });
  }, [nav, tab, canManage]);

  const ql = q.trim().toLowerCase().replace(/^@/, '');
  const people = Object.values(state.members)
    .filter((m) => !m.deactivated && (m.displayName.toLowerCase().includes(ql) || m.email.includes(ql) || m.title.toLowerCase().includes(ql)))
    .sort((a, b) => Number(!!state.online[b.userId]) - Number(!!state.online[a.userId]) || a.displayName.localeCompare(b.displayName));
  const shownGroups = groups.filter((g) => g.handle.includes(ql) || g.name.toLowerCase().includes(ql));

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={{ padding: 16, paddingBottom: 8, gap: 10 }}>
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { label: 'People', value: 'people' },
            { label: 'User groups', value: 'groups' },
          ]}
        />
        <SearchField value={q} onChangeText={setQ} placeholder={tab === 'people' ? 'Search people' : 'Search groups'} accessibilityLabel="Search" />
      </View>
      {tab === 'people' ? (
        <FlatList
          data={people}
          keyExtractor={(m) => m.userId}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={<Empty icon="users" title="No one matches" />}
          renderItem={({ item: m }) => (
            <Row
              left={<Avatar name={m.displayName} url={m.avatarUrl} size={36} online={!!state.online[m.userId]} />}
              title={m.displayName}
              subtitle={memberSubtitle(m)}
              right={m.statusEmoji ? <Text>{m.statusEmoji}</Text> : undefined}
              onPress={() => router.push(`/profile/${m.userId}`)}
            />
          )}
        />
      ) : (
        <FlatList
          data={shownGroups}
          keyExtractor={(g) => g.id}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            <Empty
              icon="at-sign"
              title="No user groups yet"
              body={canManage ? 'Tap + to create a group like @design, so people can notify a whole team at once.' : 'Groups like @design notify a whole team with one mention.'}
            />
          }
          renderItem={({ item: g }) => (
            <Row
              left={
                <View style={{ width: 36, height: 36, borderRadius: 8, backgroundColor: t.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon name="at-sign" size={18} color={t.accentInk} />
                </View>
              }
              title={`@${g.handle} · ${g.name}`}
              subtitle={`${g.memberIds.length} ${g.memberIds.length === 1 ? 'member' : 'members'}${g.description ? ` · ${g.description}` : ''}`}
              onPress={() => router.push(`/group/${g.id}`)}
              chevron
            />
          )}
        />
      )}
    </View>
  );
}
