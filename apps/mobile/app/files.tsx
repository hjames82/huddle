import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, View } from 'react-native';
import type { FileItem, FileTypeFilter } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { Chip, Empty, ErrorText, SearchField, Segmented } from '../src/components/ui';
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

  const cursorRef = useRef<string | null>(null); // scale: keyset cursor
  const load = useCallback(
    async (more?: boolean) => {
      if (!wid) return;
      try {
        const r = await api.filesPage(wid, { scope, type, q: q.trim() || undefined, cursor: more ? cursorRef.current : null });
        setFiles((l) => (more && l ? [...l, ...r.files] : r.files));
        cursorRef.current = r.nextCursor;
        setHasMore(!!r.nextCursor);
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
      <View style={{ padding: 16, paddingBottom: 4, gap: 10 }}>
        <Segmented
          value={scope}
          onChange={setScope}
          options={[
            { label: 'All files', value: 'all' },
            { label: 'Shared by me', value: 'mine' },
          ]}
        />
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          {(
            [
              ['all', 'All', 'layers'],
              ['images', 'Images', 'image'],
              ['pdfs', 'PDFs', 'file-text'],
              ['docs', 'Docs', 'file'],
            ] as const
          ).map(([v, label, icon]) => (
            <Chip key={v} label={label} icon={icon} selected={type === v} onPress={() => setType(v)} />
          ))}
        </View>
        <SearchField value={q} onChangeText={setQ} placeholder="Filter by file name" accessibilityLabel="Filter by file name" />
        <ErrorText>{error}</ErrorText>
      </View>
      <FlatList
        data={files ?? []}
        keyExtractor={(f) => f.attachment.id}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={t.accentInk}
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
          await load(true);
          setMore(false);
        }}
        ListEmptyComponent={files ? <Empty icon="file" title={scope === 'mine' ? "You haven't shared any files" : 'No files yet'} body="Files shared in conversations you can see show up here." /> : <ActivityIndicator style={{ margin: 24 }} color={t.accentInk} />}
        ListFooterComponent={more ? <ActivityIndicator style={{ margin: 12 }} color={t.accentInk} /> : undefined}
        renderItem={({ item }) => <FileRow file={item} terms={q.trim() ? [q.trim()] : []} onDeleted={(id) => setFiles((l) => l && l.filter((f) => f.attachment.id !== id))} />}
      />
    </View>
  );
}
