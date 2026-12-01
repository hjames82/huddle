import React, { useCallback, useEffect, useState } from 'react';
import { Alert, ScrollView, Share, View } from 'react-native';
import type { McpConnection } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { relative } from '../src/time';
import { Button, Empty, ErrorText, Notice, SectionTitle, Text } from '../src/components/ui';
import { readable } from '../src/layout/adaptive';

/** Account & security → Connected apps: MCP clients connected to this workspace with OAuth. */
export default function ConnectedAppsScreen() {
  const t = useTheme();
  const { state } = useStore();
  const wid = state.workspace?.id;
  const [info, setInfo] = useState<{ url: string; allowed: boolean; access: string } | null>(null);
  const [list, setList] = useState<McpConnection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!wid) return;
    const [i, c] = await Promise.all([api.mcpInfo(wid), api.mcpConnections(wid)]);
    setInfo(i);
    setList(c.connections);
  }, [wid]);
  useEffect(() => {
    load().catch((e) => setError(errorMessage(e)));
  }, [load]);

  const disconnect = (c: McpConnection) =>
    Alert.alert(`Disconnect ${c.clientName}?`, 'It loses access to this workspace right away.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Disconnect', style: 'destructive', onPress: () => wid && api.disconnectMcp(wid, c.id).then(load).catch((e) => setError(errorMessage(e))) },
    ]);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={[{ padding: 16, gap: 12 }, readable()]}>
      <Text style={{ color: t.muted }}>AI apps that use Huddle through MCP act as you in this workspace, with the permissions you allowed.</Text>
      <ErrorText>{error}</ErrorText>
      {info && !info.allowed ? <Notice icon="info">{info.access === 'off' ? 'An admin turned off MCP connections here.' : 'Guests can’t connect MCP apps here.'}</Notice> : null}
      {info?.allowed ? (
        <View style={{ gap: 8, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
          <Text style={{ fontWeight: '900' }}>Connect an app</Text>
          <Text style={{ color: t.muted, fontSize: 14 }}>Add this server URL in Claude (Settings → Connectors) or another MCP app, then sign in to Huddle.</Text>
          <Text selectable style={{ fontFamily: 'monospace', fontSize: 13 }}>{info.url}</Text>
          <Button size="sm" kind="secondary" icon="share" title="Share URL" onPress={() => Share.share({ message: info.url })} />
        </View>
      ) : null}
      <SectionTitle>Connected</SectionTitle>
      {list && list.length === 0 ? <Empty icon="link" title="No apps connected" body="Apps you connect show up here." /> : null}
      {list?.map((c) => (
        <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: t.border }}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ fontWeight: '900', fontSize: 16 }}>{c.clientName}</Text>
            <Text style={{ color: t.muted, fontSize: 13 }}>
              Connected {relative(c.createdAt)} · {c.lastUsedAt ? `last used ${relative(c.lastUsedAt)}` : 'not used yet'}
            </Text>
            <Text style={{ color: t.muted, fontSize: 12 }}>{c.scopes.join(' · ')}</Text>
          </View>
          <Button size="sm" kind="ghost" title="Disconnect" onPress={() => disconnect(c)} />
        </View>
      ))}
    </ScrollView>
  );
}
