import React, { useEffect, useState } from 'react';
import { Alert, FlatList, View } from 'react-native';
import { Text } from '../src/ui/Text';
import { router } from 'expo-router';
import type { Channel } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { Button, ChannelIcon, Empty, Icon, Row, SearchField } from '../src/components/ui';

export default function Browse() {
  const t = useTheme();
  const { state, actions } = useStore();
  const ws = state.workspace!;
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [q, setQ] = useState('');

  useEffect(() => {
    api.browseChannels(ws.id).then((r) => setChannels(r.channels)).catch((e) => Alert.alert('Error', errorMessage(e)));
  }, [ws.id]);

  async function join(c: Channel) {
    try {
      const { channel } = await api.joinChannel(ws.id, c.id);
      actions.dispatch({ type: 'channel', channel });
      router.dismiss();
      router.push(`/channel/${c.id}`);
    } catch (e) {
      Alert.alert('Could not join', errorMessage(e));
    }
  }

  const list = (channels ?? []).filter((c) => c.name.includes(q.trim().toLowerCase()));
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={{ padding: 16, paddingBottom: 8 }}>
        <SearchField value={q} onChangeText={setQ} placeholder="Find a channel" accessibilityLabel="Find a channel" />
      </View>
      <FlatList
        data={list}
        keyExtractor={(c) => c.id}
        ListEmptyComponent={channels ? <Empty icon="hash" title="No channels match" /> : undefined}
        renderItem={({ item: c }) => (
          <Row
            title={`${c.name}${c.isArchived ? ' (archived)' : ''}`}
            left={<ChannelIcon channel={c} size={24} />}
            subtitle={[c.topic || c.description, `${c.memberCount ?? 0} members`].filter(Boolean).join(' · ')}
            right={
              c.isMember ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <Icon name="check" size={14} color={t.success} />
                  <Text style={{ color: t.muted, fontSize: 14 }}>Joined</Text>
                </View>
              ) : c.isArchived ? null : (
                <Button size="sm" title="Join" onPress={() => join(c)} />
              )
            }
            onPress={() => {
              router.dismiss();
              router.push(`/channel/${c.id}`);
            }}
          />
        )}
      />
    </View>
  );
}
