import React, { useMemo, useState } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';
import { router } from 'expo-router';
import { defaultListColumns } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { relative } from '../src/time';
import { Button, Empty, ErrorText, Field, ListRow, SearchField, Segmented, Sheet } from '../src/components/ui';
import { useLoad } from '../src/polish/bits';
import { RequireWorkspace } from '../src/components/RequireWorkspace';

type Kind = 'canvases' | 'lists';
type Row = { id: string; kind: 'canvas' | 'list'; title: string; subtitle: string; updatedAt: string };

/** polish: Canvases & lists you can open (standalone, shared and channel canvases), plus "New list". */
function CollabLibraryScreenInner() {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const { data, error, reload } = useLoad(() => api.collabLibrary(ws.id), [ws.id]);
  const [kind, setKind] = useState<Kind>('canvases');
  const [q, setQ] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);
  const channelName = (id: string | null) => (id ? state.channels.find((c) => c.id === id)?.name : null);

  const rows = useMemo<Row[]>(() => {
    if (!data) return [];
    const list: Row[] =
      kind === 'canvases'
        ? data.canvases.map((c) => ({
            id: c.id,
            kind: 'canvas',
            title: c.title,
            subtitle: [channelName(c.channelId) ? `#${channelName(c.channelId)}` : null, c.level === 'view' ? 'View only' : null, `Updated ${relative(c.updatedAt)}`].filter(Boolean).join(' · '),
            updatedAt: c.updatedAt,
          }))
        : data.lists.map((l) => ({ id: l.id, kind: 'list', title: l.title, subtitle: `${l.itemCount} item${l.itemCount === 1 ? '' : 's'} · Updated ${relative(l.updatedAt)}`, updatedAt: l.updatedAt }));
    const needle = q.trim().toLowerCase();
    return (needle ? list.filter((r) => r.title.toLowerCase().includes(needle)) : list).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [data, kind, q, state.channels]); // eslint-disable-line react-hooks/exhaustive-deps

  async function createList() {
    if (!title.trim()) return;
    setBusy(true);
    setCreateErr(null);
    try {
      const { list } = await api.createList(ws.id, { title: title.trim(), columns: defaultListColumns() });
      setCreating(false);
      setTitle('');
      void reload();
      router.push(`/list/${list.id}`);
    } catch (e) {
      setCreateErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <FlatList
        style={{ flex: 1, backgroundColor: t.bg }}
        data={rows}
        keyExtractor={(r) => `${r.kind}:${r.id}`}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={15}
        windowSize={7}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => (setRefreshing(true), reload().finally(() => setRefreshing(false)))} />}
        ListHeaderComponent={
          <View style={{ padding: 16, gap: 10 }}>
            <Segmented
              options={[
                { label: `Canvases${data ? ` · ${data.canvases.length}` : ''}`, value: 'canvases' as Kind, icon: 'file-text' },
                { label: `Lists${data ? ` · ${data.lists.length}` : ''}`, value: 'lists' as Kind, icon: 'list' },
              ]}
              value={kind}
              onChange={setKind}
            />
            <SearchField placeholder={kind === 'canvases' ? 'Filter canvases' : 'Filter lists'} value={q} onChangeText={setQ} accessibilityLabel="Filter by title" />
            {kind === 'lists' && ws.role !== 'guest' ? <Button kind="secondary" icon="plus" title="New list" onPress={() => setCreating(true)} /> : null}
            {error ? <ErrorText>{error}</ErrorText> : null}
          </View>
        }
        ListEmptyComponent={
          data ? (
            q ? (
              <Empty icon="search" title="Nothing matches" />
            ) : kind === 'canvases' ? (
              <Empty icon="file-text" title="No canvases yet" body="Canvases shared with you and channel canvases show up here. Create them on the web." />
            ) : (
              <Empty icon="list" title="No lists yet" body="Track projects, requests or anything else with typed columns." />
            )
          ) : undefined
        }
        renderItem={({ item: r }) => (
          <ListRow icon={r.kind === 'canvas' ? 'file-text' : 'list'} title={r.title} subtitle={r.subtitle} chevron onPress={() => router.push((r.kind === 'canvas' ? `/canvas/${r.id}` : `/list/${r.id}`) as never)} />
        )}
      />
      <Sheet visible={creating} onClose={() => setCreating(false)} title="New list">
        <View style={{ paddingHorizontal: 20, paddingBottom: 8 }}>
          <Field label="Title" value={title} onChangeText={setTitle} placeholder="Launch checklist" autoFocus onSubmitEditing={createList} />
          <ErrorText>{createErr}</ErrorText>
          <Button title="Create list" onPress={createList} loading={busy} disabled={!title.trim()} />
        </View>
      </Sheet>
    </>
  );
}

/** Waits for the workspace (cold start from a link). */
export default function CollabLibraryScreen() {
  return (
    <RequireWorkspace>
      <CollabLibraryScreenInner />
    </RequireWorkspace>
  );
}
