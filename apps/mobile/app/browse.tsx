import React, { useCallback, useEffect, useState } from 'react';
import { Alert, FlatList, RefreshControl, View } from 'react-native';
import { Text } from '../src/ui/Text';
import type { Channel } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { Button, ChannelIcon, Empty, Icon, Loading, Row, SearchField } from '../src/components/ui';
import { leaveModalTo, RequireWorkspace } from '../src/components/RequireWorkspace';

/**
 * Browse channels. Opened directly (cold start, deep link, web reload) the store may still be
 * loading: RequireWorkspace waits for the selected workspace before this renders.
 */
export default function BrowseScreen() {
  return (
    <RequireWorkspace>
      <Browse />
    </RequireWorkspace>
  );
}

function Browse() {
  const t = useTheme();
  const { state, actions } = useStore();
  const wid = state.workspace!.id;
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [q, setQ] = useState('');

  const load = useCallback(
    (live: () => boolean = () => true) =>
      api.browseChannels(wid).then(
        (r) => {
          if (!live()) return;
          setChannels(r.channels);
          setError(null);
        },
        (e) => live() && setError(errorMessage(e)),
      ),
    [wid],
  );

  useEffect(() => {
    // A workspace switch while this is open: never show the previous workspace's channels.
    let live = true;
    setChannels(null);
    setError(null);
    void load(() => live);
    return () => {
      live = false;
    };
  }, [load]);

  async function join(c: Channel) {
    try {
      const { channel } = await api.joinChannel(wid, c.id);
      actions.dispatch({ type: 'channel', channel });
      leaveModalTo(`/channel/${c.id}`);
    } catch (e) {
      Alert.alert('Could not join', errorMessage(e));
    }
  }

  if (!channels && error) return <Empty icon="wifi-off" title="Couldn’t load channels" body={error} action={{ label: 'Try again', onPress: () => void load() }} />;
  if (!channels) return <Loading />;
  const needle = q.trim().toLowerCase();
  const list = channels.filter((c) => c.name.toLowerCase().includes(needle) || (c.topic ?? '').toLowerCase().includes(needle));
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={{ padding: 16, paddingBottom: 8 }}>
        <SearchField value={q} onChangeText={setQ} placeholder="Find a channel" accessibilityLabel="Find a channel" />
      </View>
      <FlatList
        data={list}
        keyExtractor={(c) => c.id}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => (setRefreshing(true), void load().finally(() => setRefreshing(false)))} />}
        ListEmptyComponent={<Empty icon="hash" title={channels.length ? 'No channels match' : 'No channels to browse yet'} />}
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
            onPress={() => leaveModalTo(`/channel/${c.id}`)}
          />
        )}
      />
    </View>
  );
}
