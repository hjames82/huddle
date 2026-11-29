import React, { useCallback, useState } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import type { ActivityItem } from '@huddle/shared';
import { api } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { plainText } from '../../src/notifications';
import { relative } from '../../src/time';
import { Avatar, Empty, Row } from '../../src/components/ui';

export default function Activity() {
  const t = useTheme();
  const { state } = useStore();
  const [items, setItems] = useState<ActivityItem[] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const wid = state.workspace?.id;

  const load = useCallback(async () => {
    if (!wid) return;
    const r = await api.activity(wid).catch(() => ({ items: [] as ActivityItem[] }));
    setItems(r.items);
  }, [wid]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <FlatList
        data={items ?? []}
        keyExtractor={(i) => i.message.id}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} tintColor={t.accent} />}
        ListEmptyComponent={items ? <Empty title="You’re all caught up" body="Mentions and replies to your threads show up here." /> : undefined}
        renderItem={({ item }) => {
          const author = state.members[item.message.userId]?.displayName ?? 'Someone';
          const where = item.channelName.includes(',') ? 'a direct message' : `#${item.channelName}`;
          return (
            <Row
              left={<Avatar name={author} />}
              title={`${author} ${item.kind === 'mention' ? 'mentioned you' : 'replied'} in ${where}`}
              subtitle={`${plainText(item.message.body, state.members)} · ${relative(item.message.createdAt)}`}
              onPress={() =>
                item.message.parentId ? router.push(`/thread/${item.message.parentId}`) : router.push(`/channel/${item.message.channelId}`)
              }
            />
          );
        }}
      />
    </View>
  );
}
