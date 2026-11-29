import React, { useState } from 'react';
import { FlatList, View } from 'react-native';
import { router } from 'expo-router';
import type { SearchResult } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { plainText } from '../../src/notifications';
import { relative } from '../../src/time';
import { Avatar, Empty, ErrorText, Field, Row } from '../../src/components/ui';

export default function Search() {
  const t = useTheme();
  const { state } = useStore();
  const [q, setQ] = useState('');
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wid = state.workspace?.id;

  async function run() {
    if (!wid || !q.trim()) return;
    setError(null);
    try {
      setResults((await api.search(wid, q.trim())).results);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  // People matching the query, for jumping straight into a DM.
  const people = q.trim()
    ? Object.values(state.members)
        .filter((m) => !m.deactivated && m.displayName.toLowerCase().includes(q.trim().toLowerCase()))
        .slice(0, 3)
    : [];

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={{ padding: 12, paddingBottom: 0 }}>
        <Field value={q} onChangeText={setQ} placeholder="Search messages and people" returnKeyType="search" onSubmitEditing={run} autoCorrect={false} />
        <ErrorText>{error}</ErrorText>
      </View>
      <FlatList
        data={results ?? []}
        keyExtractor={(r) => r.message.id}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <>
            {people.map((m) => (
              <Row
                key={m.userId}
                left={<Avatar name={m.displayName} size={30} online={!!state.online[m.userId]} />}
                title={m.displayName}
                subtitle={m.title || m.email}
                onPress={async () => {
                  try {
                    const { channel } = await api.openDm(wid!, [m.userId]);
                    router.push(`/channel/${channel.id}`);
                  } catch (e) {
                    setError(errorMessage(e));
                  }
                }}
              />
            ))}
          </>
        }
        ListEmptyComponent={results ? <Empty title="No messages found" body="Try different words." /> : <Empty title="Search everything" body="Press return to search messages in channels you can see." />}
        renderItem={({ item }) => {
          const author = state.members[item.message.userId]?.displayName ?? 'Someone';
          return (
            <Row
              left={<Avatar name={author} size={30} />}
              title={`${author} · ${item.channelName.includes(',') ? 'DM' : `#${item.channelName}`}`}
              subtitle={`${plainText(item.message.body, state.members)} · ${relative(item.message.createdAt)}`}
              onPress={() => (item.message.parentId ? router.push(`/thread/${item.message.parentId}`) : router.push(`/channel/${item.message.channelId}`))}
            />
          );
        }}
      />
    </View>
  );
}
