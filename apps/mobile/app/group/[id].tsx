import React, { useLayoutEffect } from 'react';
import { Alert, FlatList, Pressable, View } from 'react-native';
import { Text } from '../../src/ui/Text';
import { router, useLocalSearchParams, useNavigation } from 'expo-router';
import { canManageUserGroups } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { useStore } from '../../src/store';
import { usePeople } from '../../src/people';
import { useTheme } from '../../src/theme';
import { Avatar, Button, Empty, Row, SectionTitle } from '../../src/components/ui';
import { memberSubtitle } from '../../src/components/PeopleUI';

export default function GroupScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const nav = useNavigation();
  const { state } = useStore();
  const { groupMap, refreshGroups } = usePeople();
  const g = groupMap[id];
  const ws = state.workspace;
  const canManage = !!ws && canManageUserGroups(ws.role, ws.settings);

  useLayoutEffect(() => {
    nav.setOptions({
      title: g ? `@${g.handle}` : 'User group',
      headerRight: () =>
        canManage && g ? (
          <Pressable onPress={() => router.push(`/group-edit?id=${g.id}`)} style={{ paddingHorizontal: 12 }}>
            <Text style={{ color: t.accent, fontSize: 16, fontWeight: '600' }}>Edit</Text>
          </Pressable>
        ) : null,
    });
  }, [nav, g, canManage, t.accent]);

  if (!ws) return null;
  if (!g) return <Empty title="Group not found" body="It may have been deleted." />;
  const defaults = g.defaultChannelIds.map((cid) => state.channels.find((c) => c.id === cid)?.name).filter(Boolean);

  function remove() {
    Alert.alert(`Delete @${g!.handle}?`, 'Messages that mention it will show it as an unknown group.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await api.deleteGroup(ws!.id, g!.id);
            await refreshGroups();
            router.back();
          } catch (e) {
            Alert.alert('Could not delete', errorMessage(e));
          }
        },
      },
    ]);
  }

  return (
    <FlatList
      style={{ flex: 1, backgroundColor: t.bg }}
      data={g.memberIds}
      keyExtractor={(u) => u}
      ListHeaderComponent={
        <View>
          <View style={{ padding: 16 }}>
            <Text style={{ color: t.text, fontSize: 20, fontWeight: '700' }}>{g.name}</Text>
            {g.description ? <Text style={{ color: t.muted, marginTop: 4 }}>{g.description}</Text> : null}
            {defaults.length ? <Text style={{ color: t.muted, marginTop: 8, fontSize: 13 }}>Default channels: {defaults.map((n) => `#${n}`).join(', ')}</Text> : null}
          </View>
          <SectionTitle>{`${g.memberIds.length} ${g.memberIds.length === 1 ? 'member' : 'members'}`}</SectionTitle>
        </View>
      }
      renderItem={({ item: uid }) => {
        const m = state.members[uid];
        return (
          <Row
            left={<Avatar name={m?.displayName ?? '?'} url={m?.avatarUrl} size={32} online={!!state.online[uid]} />}
            title={m?.displayName ?? 'Former member'}
            subtitle={m ? memberSubtitle(m) : undefined}
            onPress={() => router.push(`/profile/${uid}`)}
          />
        );
      }}
      ListFooterComponent={canManage ? <View style={{ padding: 16 }}><Button kind="danger" title="Delete group" onPress={remove} /></View> : undefined}
    />
  );
}
