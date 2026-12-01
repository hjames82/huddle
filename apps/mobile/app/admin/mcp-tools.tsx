import React from 'react';
import { FlatList, View } from 'react-native';
import { api } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { AdminOnly } from '../../src/components/AdminOnly';
import { Empty, ErrorText, Icon, Notice, Tag, Text } from '../../src/components/ui';
import { ManageOnWeb, useLoad } from '../../src/polish/bits';

/** polish: Admin → AI → Connected tools (MCP servers Ask Broken AI may use), read-only. */
function McpTools() {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const { data, error } = useLoad(() => api.remoteMcpServers(ws.id).then((r) => r.servers), [ws.id]);
  return (
    <FlatList
      style={{ flex: 1, backgroundColor: t.bg }}
      data={data ?? []}
      keyExtractor={(s) => s.id}
      ListHeaderComponent={
        <View>
          <Notice icon="tool">Tool servers that Ask Broken AI can call for people in this workspace. Add, edit or limit their tools on the web.</Notice>
          {error ? (
            <View style={{ paddingHorizontal: 16 }}>
              <ErrorText>{error}</ErrorText>
            </View>
          ) : null}
        </View>
      }
      ListEmptyComponent={data ? <Empty icon="tool" title="No connected tools" body="Connect an MCP server on the web to give Ask Broken AI more abilities." /> : undefined}
      ListFooterComponent={<ManageOnWeb path={`/w/${ws.id}/admin/ai`} title="Manage connected tools on the web" />}
      renderItem={({ item: s }) => (
        <View
          style={{ flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: t.border, opacity: s.enabled ? 1 : 0.6 }}
          accessible
          accessibilityLabel={`${s.name}, ${s.enabled ? 'on' : 'off'}. ${s.description}`}
        >
          <Icon name="tool" size={20} color={t.muted} style={{ marginTop: 2 }} />
          <View style={{ flex: 1, gap: 2 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={{ fontWeight: '900', fontSize: 16, flexShrink: 1 }} numberOfLines={1}>
                {s.name}
              </Text>
              <Tag label={s.enabled ? 'On' : 'Off'} tone={s.enabled ? 'accent' : 'muted'} />
            </View>
            {s.description ? <Text style={{ color: t.muted, fontSize: 14 }}>{s.description}</Text> : null}
            <Text style={{ color: t.muted, fontSize: 12 }} numberOfLines={1}>
              {s.url}
            </Text>
            <Text style={{ color: t.muted, fontSize: 12 }}>{s.allowedTools === null ? 'All tools allowed' : `${s.allowedTools.length} tool${s.allowedTools.length === 1 ? '' : 's'} allowed: ${s.allowedTools.join(', ')}`}</Text>
          </View>
        </View>
      )}
    />
  );
}

export default function Screen() {
  return (
    <AdminOnly>
      <McpTools />
    </AdminOnly>
  );
}
