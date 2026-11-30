import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { itemMatches, listCellText, personName, validateListValue, type List, type ListColumn, type ListComment, type ListItem, type ListValue } from '@huddle/shared';
import { api, errorMessage } from '../../src/api';
import { subscribe } from '../../src/bus';
import { useStore } from '../../src/store';
import { useTheme } from '../../src/theme';
import { relative } from '../../src/time';
import { Avatar, Button, Chip, Empty, Icon, Loading, SearchField, Sheet, Switch, Text, TextField } from '../../src/components/ui';

const OPTION_TINT: Record<string, string> = { gray: '#8E8E93', blue: '#1D9BD1', green: '#2BAC76', yellow: '#C99A06', orange: '#F76B15', red: '#E5484D', purple: '#8E4EC6', pink: '#D6409F' };

/** A list on mobile: items as cards (the table, folded), tap to edit fields and comment. Live. */
export default function ListScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const { state, actions } = useStore();
  const wid = state.workspace?.id;
  const [list, setList] = useState<List | null>(null);
  const [items, setItems] = useState<ListItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const nameOf = useCallback((uid: string) => state.members[uid]?.displayName, [state.members]);

  const load = useCallback(async () => {
    if (!wid) return;
    try {
      const r = await api.getList(wid, id);
      setList(r.list);
      setItems(r.items);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [wid, id]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    const sock = actions.getSocket();
    if (wid) sock?.emit('list.join', { workspaceId: wid, listId: id });
    const offs = [
      subscribe('list.item', (p: { listId: string; item: ListItem }) => p.listId === id && setItems((l) => (l.some((x) => x.id === p.item.id) ? l.map((x) => (x.id === p.item.id ? p.item : x)) : [...l, p.item]))),
      subscribe('list.itemRemoved', (p: { listId: string; itemId: string }) => p.listId === id && setItems((l) => l.filter((x) => x.id !== p.itemId))),
      subscribe('list.updated', (p: { listId: string; deleted?: boolean }) => {
        if (p.listId !== id) return;
        if (p.deleted) setError('This list was deleted.');
        else {
          load();
          if (wid) sock?.emit('list.join', { workspaceId: wid, listId: id });
        }
      }),
    ];
    return () => {
      offs.forEach((f) => f());
      sock?.emit('list.leave', { listId: id });
    };
  }, [id, wid, load, actions]);

  const shown = useMemo(() => (list ? items.filter((it) => itemMatches(list.columns, it, [], q, nameOf)).sort((a, b) => a.position - b.position) : []), [list, items, q, nameOf]);

  if (error) return <Empty icon="lock" title="Can’t open this list" body={error} />;
  if (!list || !wid) return <Loading />;
  const canEdit = list.level === 'edit';
  const [first, ...rest] = list.columns;
  const opened = items.find((x) => x.id === open) ?? null;

  async function setValue(item: ListItem, col: ListColumn, value: ListValue) {
    const v = validateListValue(col, value);
    if (!v.ok) return Alert.alert('Can’t save', v.error);
    setItems((l) => l.map((x) => (x.id === item.id ? { ...x, values: { ...x.values, [col.id]: v.value } } : x)));
    try {
      const r = await api.updateListItem(wid!, id, item.id, { values: { [col.id]: v.value } });
      setItems((l) => l.map((x) => (x.id === item.id ? r.item : x)));
    } catch (e) {
      Alert.alert('Could not save', errorMessage(e));
      load();
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Stack.Screen options={{ title: list.title }} />
      <FlatList
        data={shown}
        keyExtractor={(it) => it.id}
        contentContainerStyle={{ padding: 12, gap: 8, paddingBottom: 40 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => (setRefreshing(true), load().finally(() => setRefreshing(false)))} />}
        ListHeaderComponent={
          <View style={{ gap: 8, marginBottom: 4 }}>
            <Text style={{ color: t.muted, fontSize: 13 }}>
              {items.length} {items.length === 1 ? 'item' : 'items'} · Updated {relative(list.updatedAt)}
              {canEdit ? '' : ' · View only'}
            </Text>
            <SearchField value={q} onChangeText={setQ} placeholder="Filter items" />
            {canEdit ? (
              <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                <View style={{ flex: 1 }}>
                  <TextField value={adding} onChangeText={setAdding} placeholder="Add an item" accessibilityLabel="New item" containerStyle={{ marginBottom: 0 }} returnKeyType="done" onSubmitEditing={() => add()} />
                </View>
                <Button title="Add" size="sm" disabled={!adding.trim()} onPress={add} />
              </View>
            ) : null}
          </View>
        }
        ListEmptyComponent={<Empty icon="list" title={items.length ? 'No matches' : 'No items yet'} />}
        renderItem={({ item }) => (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${listCellText(first, item.values[first.id] ?? null) || 'Untitled'}. Open item`}
            onPress={() => setOpen(item.id)}
            style={({ pressed }) => [s.card, { backgroundColor: t.card, borderColor: t.border, opacity: pressed ? 0.85 : 1 }]}
          >
            <Text style={{ fontWeight: '900', fontSize: 16, color: t.text }}>{listCellText(first, item.values[first.id] ?? null) || 'Untitled'}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
              {rest.map((c) => {
                const v = item.values[c.id];
                if (v === undefined || v === null) return null;
                if (c.type === 'select') {
                  const o = c.options?.find((x) => x.id === v);
                  return o ? <OptionPill key={c.id} label={o.label} color={o.color} /> : null;
                }
                return (
                  <Text key={c.id} style={{ color: t.muted, fontSize: 13 }}>
                    {c.name}: {listCellText(c, v, nameOf)}
                  </Text>
                );
              })}
              {item.commentCount ? (
                <Text style={{ color: t.muted, fontSize: 13 }}>
                  <Icon name="message-square" size={12} /> {item.commentCount}
                </Text>
              ) : null}
            </View>
          </Pressable>
        )}
      />
      <Sheet visible={!!opened} onClose={() => setOpen(null)} title={opened ? listCellText(first, opened.values[first.id] ?? null) || 'Item' : ''}>
        {opened ? <ItemEditor wid={wid} list={list} item={opened} canEdit={canEdit} onChange={(c, v) => setValue(opened, c, v)} onDelete={() => api.deleteListItem(wid, id, opened.id).then(() => (setItems((l) => l.filter((x) => x.id !== opened.id)), setOpen(null))).catch((e) => Alert.alert('Error', errorMessage(e)))} /> : null}
      </Sheet>
    </View>
  );

  async function add() {
    const v = adding.trim();
    if (!v || !wid) return;
    try {
      const r = await api.addListItem(wid, id, { [first.id]: v });
      setItems((l) => (l.some((x) => x.id === r.item.id) ? l : [...l, r.item]));
      setAdding('');
      if (rest.length) setOpen(r.item.id); // polish: fill in the other fields right away
    } catch (e) {
      Alert.alert('Could not add', errorMessage(e));
    }
  }
}

function OptionPill({ label, color }: { label: string; color: string }) {
  const c = OPTION_TINT[color] ?? OPTION_TINT.gray;
  return (
    <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, backgroundColor: `${c}26` }}>
      <Text style={{ color: c, fontSize: 12, fontWeight: '900' }}>{label}</Text>
    </View>
  );
}

function ItemEditor({ wid, list, item, canEdit, onChange, onDelete }: { wid: string; list: List; item: ListItem; canEdit: boolean; onChange: (c: ListColumn, v: ListValue) => void; onDelete: () => void }) {
  const t = useTheme();
  const { state } = useStore();
  const [comments, setComments] = useState<ListComment[] | null>(null);
  const [body, setBody] = useState('');
  useEffect(() => {
    api.listItemComments(wid, list.id, item.id).then((r) => setComments(r.comments)).catch(() => setComments([]));
    return subscribe('list.comment', (p: { itemId: string; comment: ListComment }) => p.itemId === item.id && setComments((l) => (l && !l.some((c) => c.id === p.comment.id) ? [...l, p.comment] : l)));
  }, [wid, list.id, item.id]);
  const people = Object.values(state.members).filter((m) => !m.deactivated && !m.isBot);
  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 24, gap: 12 }} keyboardShouldPersistTaps="handled">
      {list.columns.map((c) => {
        const v = item.values[c.id] ?? null;
        return (
          <View key={c.id} style={{ gap: 6 }}>
            <Text style={{ color: t.muted, fontSize: 13, fontWeight: '700' }}>{c.name}</Text>
            {!canEdit ? (
              <Text style={{ color: t.text, fontSize: 15 }}>{listCellText(c, v, (id) => state.members[id]?.displayName) || '—'}</Text>
            ) : c.type === 'checkbox' ? (
              <Switch value={!!v} onValueChange={(x) => onChange(c, x)} accessibilityLabel={c.name} />
            ) : c.type === 'select' || c.type === 'person' ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                {(c.type === 'select' ? (c.options ?? []).map((o) => ({ id: o.id, label: o.label })) : people.map((m) => ({ id: m.userId, label: m.displayName }))).map((o) => (
                  <Chip key={o.id} label={o.label} selected={v === o.id} onPress={() => onChange(c, v === o.id ? null : o.id)} />
                ))}
              </ScrollView>
            ) : (
              <TextField
                defaultValue={v === null ? '' : String(v)}
                placeholder={c.type === 'date' ? 'YYYY-MM-DD' : c.type === 'number' ? '0' : ''}
                keyboardType={c.type === 'number' ? 'decimal-pad' : 'default'}
                containerStyle={{ marginBottom: 0 }}
                onEndEditing={(e) => {
                  const x = e.nativeEvent.text.trim();
                  const next = x === '' ? null : c.type === 'number' ? Number(x) : x;
                  if (next !== v) onChange(c, next);
                }}
              />
            )}
          </View>
        );
      })}
      <Text style={{ fontWeight: '900', fontSize: 16, color: t.text, marginTop: 8 }}>Comments</Text>
      {comments === null ? <Text style={{ color: t.muted }}>Loading…</Text> : comments.length === 0 ? <Text style={{ color: t.muted }}>No comments yet.</Text> : null}
      {comments?.map((c) => (
        <View key={c.id} style={{ flexDirection: 'row', gap: 10 }}>
          <Avatar name={state.members[c.userId]?.displayName ?? '?'} url={state.members[c.userId]?.avatarUrl} size={28} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontWeight: '900', color: t.text }}>
              {personName(c.userId, (x) => state.members[x]?.displayName)} <Text style={{ color: t.muted, fontWeight: '400', fontSize: 12 }}>{relative(c.createdAt)}</Text>
            </Text>
            <Text style={{ color: t.text }}>{c.body}</Text>
          </View>
        </View>
      ))}
      <TextField value={body} onChangeText={setBody} placeholder="Add a comment…" multiline containerStyle={{ marginBottom: 0 }} />
      <Button
        title="Comment"
        size="sm"
        disabled={!body.trim()}
        onPress={() =>
          api
            .addListItemComment(wid, list.id, item.id, body.trim())
            .then((r) => {
              setComments((l) => (l && !l.some((x) => x.id === r.comment.id) ? [...l, r.comment] : l));
              setBody('');
            })
            .catch((e) => Alert.alert('Error', errorMessage(e)))
        }
      />
      {canEdit ? <Button title="Delete item" kind="danger" size="sm" onPress={() => Alert.alert('Delete this item?', undefined, [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: onDelete }])} /> : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 16, padding: 12 },
});
