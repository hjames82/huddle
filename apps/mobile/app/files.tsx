import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, View } from 'react-native';
import type { FileItem, FileTypeFilter } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { Empty, ErrorText, Field, Segmented } from '../src/components/ui';
import { FileRow } from '../src/components/PeopleUI';

/** Files shared in conversations you can see. Tap to open, long-press (or ⋯) for more. */
export default function FilesScreen() {
  const t = useTheme();
  const { state } = useStore();
  const wid = state.workspace?.id;
  const [scope, setScope] = useState<'all' | 'mine'>('all');
  const [type, setType] = useState<FileTypeFilter>('all');
  const [q, setQ] = useState('');
  const [files, setFiles] = useState<FileItem[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [more, setMore] = useState(false);

  const load = useCallback(
    async (before?: string) => {
      if (!wid) return;
      try {
        const r = await api.listFiles(wid, { scope, type, q: q.trim() || undefined, before });
        setFiles((l) => (before && l ? [...l, ...r.files] : r.files));
        setHasMore(r.hasMore);
        setError(null);
      } catch (e) {
        setError(errorMessage(e));
      }
    },
    [wid, scope, type, q],
  );

  useEffect(() => {
    const id = setTimeout(() => load(), q ? 250 : 0);
    return () => clearTimeout(id);
  }, [load, q]);

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={{ padding: 12, paddingBottom: 0, gap: 8 }}>
        <Segmented
          value={scope}
          onChange={setScope}
          options={[
            { label: 'All files', value: 'all' },
            { label: 'Shared by me', value: 'mine' },
          ]}
        />
        <Segmented
          value={type}
          onChange={setType}
          options={[
            { label: 'All', value: 'all' },
            { label: 'Images', value: 'images' },
            { label: 'PDFs', value: 'pdfs' },
            { label: 'Docs', value: 'docs' },
          ]}
        />
        <Field value={q} onChangeText={setQ} placeholder="Filter by file name" autoCorrect={false} autoCapitalize="none" />
        <ErrorText>{error}</ErrorText>
      </View>
      <FlatList
        data={files ?? []}
        keyExtractor={(f) => f.attachment.id}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={t.accent}
            onRefresh={async () => {
              setRefreshing(true);
              await load();
              setRefreshing(false);
            }}
          />
        }
        onEndReached={async () => {
          if (!hasMore || more || !files?.length) return;
          setMore(true);
          await load(files[files.length - 1].createdAt);
          setMore(false);
        }}
        ListEmptyComponent={files ? <Empty title={scope === 'mine' ? "You haven't shared any files" : 'No files yet'} body="Files shared in conversations you can see show up here." /> : <ActivityIndicator style={{ margin: 24 }} color={t.accent} />}
        ListFooterComponent={more ? <ActivityIndicator style={{ margin: 12 }} color={t.accent} /> : undefined}
        renderItem={({ item }) => <FileRow file={item} terms={q.trim() ? [q.trim()] : []} onDeleted={(id) => setFiles((l) => l && l.filter((f) => f.attachment.id !== id))} />}
      />
    </View>
  );
}
