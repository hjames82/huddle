import React, { useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, View } from 'react-native';
import { channelRetentionLabel, RETENTION_PRESETS, retentionLabel, type Channel, type ChannelRetention } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { AdminOnly } from '../../src/components/AdminOnly';
import { ActionSheet, Empty, ErrorText, Icon, Notice, SearchField, Tag, Text } from '../../src/components/ui';
import { useLoad } from '../../src/polish/bits';

/** polish: Admin → Channels — default channels, admins-only posting, retention (owners) and archive. */
function ChannelsAdmin() {
  const t = useTheme();
  const { state, actions } = useStore();
  const ws = state.workspace!;
  const owner = ws.role === 'owner';
  const { data, error, setError, reload } = useLoad(() => api.adminChannels(ws.id).then((r) => r.channels), [ws.id]);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Channel | null>(null);
  const [retention, setRetention] = useState<Channel | null>(null);
  const shown = useMemo(() => (data ?? []).filter((c) => c.name.includes(q.trim().toLowerCase())), [data, q]);
  const wsDays = ws.settings.messageRetentionDays;

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await Promise.all([reload(), actions.refreshChannels()]);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const archive = (c: Channel) =>
    c.isArchived
      ? run(() => api.archiveChannel(ws.id, c.id, false))
      : Alert.alert(`Archive #${c.name}?`, 'It becomes read-only and leaves everyone’s sidebar.', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Archive', style: 'destructive', onPress: () => void run(() => api.archiveChannel(ws.id, c.id, true)) },
        ]);

  const retentionOptions: ChannelRetention[] = [null, 'forever', ...RETENTION_PRESETS];
  return (
    <>
      <FlatList
        style={{ flex: 1, backgroundColor: t.bg }}
        data={shown}
        keyExtractor={(c) => c.id}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={{ paddingBottom: 8 }}>
            <Notice icon="hash">Every public and private channel. Private channels’ messages stay private — you only see their names here.</Notice>
            <View style={{ paddingHorizontal: 16, gap: 8 }}>
              <SearchField placeholder="Filter channels" value={q} onChangeText={setQ} accessibilityLabel="Filter channels" />
              <ErrorText>{error}</ErrorText>
            </View>
          </View>
        }
        ListEmptyComponent={data ? <Empty icon="hash" title="No channels match" /> : undefined}
        renderItem={({ item: c }) => (
          <Pressable
            onPress={() => setOpen(c)}
            accessibilityRole="button"
            accessibilityLabel={`${c.name}, ${c.memberCount ?? 0} members${c.isDefault ? ', default' : ''}${c.isArchived ? ', archived' : ''}. Channel settings`}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: t.border, opacity: c.isArchived ? 0.6 : 1, backgroundColor: pressed ? t.surface : undefined })}
          >
            <Icon name={c.kind === 'private' ? 'lock' : 'hash'} size={18} color={t.muted} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontWeight: '700', fontSize: 16 }}>{c.name}</Text>
              <Text style={{ color: t.muted, fontSize: 13 }} numberOfLines={1}>
                {c.memberCount ?? 0} members · Keep: {channelRetentionLabel(c.retentionDays, wsDays)}
              </Text>
              <View style={{ flexDirection: 'row', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                {c.isDefault ? <Tag label="Default" tone="accent" /> : null}
                {c.postingPolicy === 'admins' ? <Tag label="Admins post" /> : null}
                {c.isArchived ? <Tag label="Archived" /> : null}
              </View>
            </View>
            <Icon name="more-horizontal" size={20} color={t.muted} />
          </Pressable>
        )}
      />
      <ActionSheet
        visible={!!open}
        onClose={() => setOpen(null)}
        title={open ? `#${open.name}` : undefined}
        actions={
          open
            ? [
                ...(open.kind === 'public' && !open.isArchived
                  ? [{ label: 'Default channel (new members join)', icon: 'user-plus' as const, checked: open.isDefault, onPress: () => void run(() => api.updateChannel(ws.id, open.id, { isDefault: !open.isDefault })) }]
                  : []),
                ...(!open.isArchived
                  ? [
                      {
                        label: 'Only admins can post',
                        icon: 'volume-x' as const,
                        checked: open.postingPolicy === 'admins',
                        onPress: () => void run(() => api.updateChannel(ws.id, open.id, { postingPolicy: open.postingPolicy === 'admins' ? 'everyone' : 'admins' })),
                      },
                    ]
                  : []),
                ...(owner ? [{ label: `Keep messages: ${channelRetentionLabel(open.retentionDays, wsDays)}`, icon: 'clock' as const, onPress: () => setRetention(open) }] : []),
                { label: open.isArchived ? 'Unarchive' : 'Archive channel', icon: 'archive' as const, destructive: !open.isArchived, onPress: () => archive(open) },
              ]
            : []
        }
      />
      <ActionSheet
        visible={!!retention}
        onClose={() => setRetention(null)}
        title="Keep messages"
        actions={retentionOptions.map((v) => ({
          label: v === null ? `Workspace default (${retentionLabel(wsDays).toLowerCase()})` : v === 'forever' ? 'Keep forever' : retentionLabel(v),
          checked: (retention?.retentionDays ?? null) === v,
          onPress: () => retention && void run(() => api.setChannelRetention(ws.id, retention.id, v)),
        }))}
      />
    </>
  );
}

export default function Screen() {
  return (
    <AdminOnly>
      <ChannelsAdmin />
    </AdminOnly>
  );
}
