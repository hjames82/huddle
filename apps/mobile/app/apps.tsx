import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';
import { SCOPES, type AppSummary, type Scope } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { Empty, ErrorText, Notice } from '../src/components/ui';
import { Text } from '../src/ui/Text';
import { AppAvatar } from '../src/components/AppBlocks';

type Row = AppSummary & { scopes: Scope[]; installedAt: string };

/** Apps installed in this workspace and what each may do (read-only; build and manage apps on the web). */
export default function AppsScreen() {
  const t = useTheme();
  const { state } = useStore();
  const wid = state.workspace?.id;
  const [apps, setApps] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async () => {
    if (!wid) return;
    try {
      setApps((await api.appDirectory(wid)).apps);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [wid]);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <FlatList
      style={{ flex: 1, backgroundColor: t.bg }}
      data={apps ?? []}
      keyExtractor={(a) => a.id}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => (setRefreshing(true), load().finally(() => setRefreshing(false)))} />}
      ListHeaderComponent={
        <View style={{ padding: 16, gap: 8 }}>
          <Notice icon="monitor">Build apps, add them to channels and manage tokens from Apps on the web.</Notice>
          {error ? <ErrorText>{error}</ErrorText> : null}
        </View>
      }
      ListEmptyComponent={apps ? <Empty icon="grid" title="No apps yet" body="Apps post updates, answer slash commands and add buttons to messages." /> : undefined}
      renderItem={({ item: a }) => (
        <View style={{ flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: t.border }} accessible accessibilityLabel={`${a.name}. ${a.description}`}>
          <AppAvatar emoji={a.iconEmoji} color={a.iconColor} size={40} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ fontWeight: '900', fontSize: 16 }}>{a.name}</Text>
            {a.description ? <Text style={{ color: t.muted, fontSize: 14 }}>{a.description}</Text> : null}
            <Text style={{ color: t.muted, fontSize: 12, marginTop: 4 }}>
              {a.scopes.length ? a.scopes.map((s) => SCOPES[s] ?? s).join(' · ') : 'No permissions'}
            </Text>
          </View>
        </View>
      )}
    />
  );
}
