import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { clientBadge, type ClientViewPreview, type Message } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { dayOf, timeOf } from '../src/time';
import { Avatar, Button, Empty, Loading, Notice, Text } from '../src/components/ui';
import { MessageBody } from '../src/components/MessageBody';
import { RequireWorkspace } from '../src/components/RequireWorkspace';
import { readable } from '../src/layout/adaptive';

/**
 * clients: "See this channel as <client>" — a read-only preview of exactly what that client gets,
 * from the same server filter (GET /channels/:cid/client-view/:uid). Staff in the channel only.
 * Params: ?channel=<channelId>&client=<userId>.
 */
export default function ClientViewScreen() {
  return (
    <RequireWorkspace>
      <ClientView />
    </RequireWorkspace>
  );
}

function ClientView() {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const { channel: cid, client: uid } = useLocalSearchParams<{ channel: string; client: string }>();
  const [view, setView] = useState<ClientViewPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [older, setOlder] = useState(false);

  const load = useCallback(() => {
    setError(null);
    return api.clientView(ws.id, cid, uid).then(setView, (e) => setError(errorMessage(e)));
  }, [ws.id, cid, uid]);
  useEffect(() => {
    setView(null);
    void load();
  }, [load]);

  async function more() {
    if (!view?.hasMore || older) return;
    setOlder(true);
    try {
      const r = await api.clientView(ws.id, cid, uid, { before: view.messages[0]?.id });
      setView({ ...view, messages: [...r.messages, ...view.messages], hasMore: r.hasMore });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setOlder(false);
    }
  }

  const name = view?.client.displayName ?? state.members[uid]?.displayName ?? 'client';
  const title = view ? `${view.channel.kind === 'private' ? '' : '#'}${view.channel.name} as ${name}` : 'Client view';
  if (!uid || !cid) return <Empty icon="eye-off" title="Nothing to preview" />;
  if (!view && error) return <Empty icon="eye-off" title="Can’t show this preview" body={error} action={{ label: 'Try again', onPress: () => void load() }} />;
  if (!view) return <Loading />;
  const who = (id: string) => (id === view.client.userId ? view.client : state.members[id]);
  const people = view.memberIds.map((id) => who(id)?.displayName ?? 'Someone');
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Stack.Screen options={{ title }} />
      <FlatList<Message>
        data={view.messages}
        keyExtractor={(m) => m.id}
        contentContainerStyle={[{ paddingVertical: 12 }, readable()]}
        ListEmptyComponent={<Empty icon="message-square" title="Nothing here yet" body={`${name} doesn’t see any messages in this channel yet.`} />}
        ListHeaderComponent={
          <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 8 }}>
            <Notice icon="eye">{`Read-only preview of exactly what ${name} (${clientBadge(view.client) ?? 'Client'}) sees: your team’s messages and their own company’s. Other clients and their reactions are hidden.`}</Notice>
            <Text style={{ color: t.muted, fontSize: 13 }}>{`Sees ${people.length} ${people.length === 1 ? 'person' : 'people'}: ${people.join(', ')}`}</Text>
            {view.hasMore ? <Button size="sm" kind="secondary" title="Load older messages" loading={older} onPress={() => void more()} /> : null}
          </View>
        }
        renderItem={({ item: m }) => {
          const author = who(m.userId);
          const n = author?.displayName ?? 'Someone';
          return (
            <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingVertical: 8 }} accessible accessibilityLabel={`${n}, ${dayOf(m.createdAt)} ${timeOf(m.createdAt)}`}>
              <Avatar name={n} url={author?.avatarUrl} size={32} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 14 }}>
                  <Text style={{ fontWeight: '900' }}>{n}</Text>
                  <Text style={{ color: t.muted, fontSize: 12 }}>{`  ${dayOf(m.createdAt)} · ${timeOf(m.createdAt)}`}</Text>
                </Text>
                {m.body ? <MessageBody body={m.body} members={state.members} workspaceId={ws.id} /> : null}
                {m.attachments.length ? <Text style={{ color: t.muted, fontSize: 13 }}>{`${m.attachments.length} file${m.attachments.length === 1 ? '' : 's'}`}</Text> : null}
                {m.replyCount ? <Text style={{ color: t.muted, fontSize: 13 }}>{`${m.replyCount} ${m.replyCount === 1 ? 'reply' : 'replies'}`}</Text> : null}
              </View>
            </View>
          );
        }}
      />
    </View>
  );
}
