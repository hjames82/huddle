import { MessageRefs } from '../src/components/MessageRefs';
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  detectTimeZone,
  parseSearchQuery,
  removeSearchToken,
  tokenizeSearch,
  type Channel,
  type FileItem,
  type Member,
  type SearchResult,
  type SearchTab,
  type CollabSearchHit,
} from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { channelLabel, useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { plainText } from '../src/notifications';
import { relative } from '../src/time';
import { kv } from '../src/storage';
import { Avatar, ChannelIcon, Chip, EmptyState, ErrorText, Icon, IconButton, ListRow, SectionHeader, Text, TextInput } from '../src/components/ui';
import { DmAvatar, isDmChannel } from '../src/components/ConversationRow';
import { FileRow, Highlighted, memberSubtitle } from '../src/components/PeopleUI';
import { previewBody } from '../src/chan';

const QUICK = ['from:me', 'to:me', 'has:link', 'has:file', 'has:image', 'is:thread', 'is:saved', 'during:today'];
const MAX_RECENT = 8;
const TABS: { value: Tab; label: string }[] = [
  { value: 'messages', label: 'Messages' },
  { value: 'files', label: 'Files' },
  { value: 'channels', label: 'Channels' },
  { value: 'people', label: 'People' },
  { value: 'collab', label: 'Canvases & lists' }, // polish
];
/** polish: the server search tabs plus canvases & lists (its own endpoint). */
type Tab = SearchTab | 'collab';

type Results = (
  | { tab: 'messages'; results: SearchResult[]; terms: string[]; invalid: string[] }
  | { tab: 'files'; files: FileItem[]; terms: string[]; invalid: string[] }
  | { tab: 'channels'; channels: Channel[] }
  | { tab: 'people'; members: Member[] }
  | { tab: 'collab'; hits: CollabSearchHit[] }
) & { nextCursor?: string | null }; // scale: cursor pages

/** "Jump to or search…": jump to a conversation or person as you type, or search everything. */
export default function Search() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { state } = useStore();
  const wid = state.workspace?.id;
  const meId = state.user?.id;
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [tab, setTab] = useState<Tab>('messages');
  const [data, setData] = useState<Results | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const recentKey = `huddle.recentSearches.${wid}`;

  useEffect(() => {
    if (!wid) return;
    kv.get(recentKey)
      .then((v) => setRecent(v ? JSON.parse(v) : []))
      .catch(() => setRecent([]));
  }, [wid]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!wid || !term) {
      setData(null);
      return;
    }
    let live = true;
    setLoading(true);
    setError(null);
    (tab === 'collab' ? api.collabSearch(wid, term) : api.searchPage(wid, tab, term, { tz: detectTimeZone() ?? undefined, limit: 30 }))
      .then((r) => live && setData({ tab, ...(r as any) }))
      .catch((e) => live && setError(errorMessage(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [wid, term, tab]);

  const [moreBusy, setMoreBusy] = useState(false);
  async function loadMore() {
    if (!wid || !data?.nextCursor || moreBusy || tab === 'collab') return; // canvases & lists come in one page
    setMoreBusy(true);
    try {
      const r: any = await api.searchPage(wid, tab, term, { tz: detectTimeZone() ?? undefined, limit: 30, cursor: data.nextCursor });
      setData((d) => {
        if (!d || d.tab !== tab) return d;
        if (d.tab === 'messages') return { ...d, results: [...d.results, ...r.results], nextCursor: r.nextCursor };
        if (d.tab === 'files') return { ...d, files: [...d.files, ...r.files], nextCursor: r.nextCursor };
        if (d.tab === 'channels') return { ...d, channels: [...d.channels, ...r.channels], nextCursor: r.nextCursor };
        return { ...d, members: [...d.members, ...r.members], nextCursor: r.nextCursor };
      });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setMoreBusy(false);
    }
  }

  function run(next: string) {
    const v = next.trim();
    setQ(v);
    setTerm(v);
    if (!v) return;
    const list = [v, ...recent.filter((r) => r !== v)].slice(0, MAX_RECENT);
    setRecent(list);
    kv.set(recentKey, JSON.stringify(list)).catch(() => {});
  }

  const chips = useMemo(() => tokenizeSearch(term).filter((x) => x.key), [term]);
  const invalid = useMemo(() => parseSearchQuery(term).invalid, [term]);

  // Quick switcher matches while typing (before a search is run).
  const typing = q.trim() && q.trim() !== term;
  const jump = useMemo(() => {
    const needle = q.trim().toLowerCase().replace(/^[#@]/, '');
    if (!needle) return { channels: [] as Channel[], people: [] as Member[] };
    const channels = state.channels
      .filter((c) => channelLabel(c, state.members, meId).toLowerCase().includes(needle))
      .sort((a, b) => Number(isDmChannel(a)) - Number(isDmChannel(b)))
      .slice(0, 6);
    const dmWith = new Set(state.channels.filter((c) => c.kind === 'dm').flatMap((c) => c.memberIds ?? []));
    const people = Object.values(state.members)
      .filter((m) => !m.deactivated && m.userId !== meId && !dmWith.has(m.userId) && m.displayName.toLowerCase().includes(needle))
      .slice(0, 4);
    return { channels, people };
  }, [q, state.channels, state.members, meId]);

  const listProps = { keyboardShouldPersistTaps: 'handled' as const, keyboardDismissMode: 'on-drag' as const, style: { flex: 1 } };
  let body: React.ReactNode = null;
  if (typing) {
    body = (
      <ScrollView {...listProps}>
        <ListRow icon="search" title={`Search for “${q.trim()}”`} onPress={() => run(q)} />
        {jump.channels.length ? <SectionHeader>Jump to</SectionHeader> : null}
        {jump.channels.map((c) => (
          <ListRow
            key={c.id}
            title={isDmChannel(c) ? channelLabel(c, state.members, meId) : c.name}
            left={isDmChannel(c) ? <DmAvatar channel={c} size={28} /> : <View style={{ width: 28, alignItems: 'center' }}><ChannelIcon channel={c} size={22} /></View>}
            onPress={() => router.replace(`/channel/${c.id}`)}
          />
        ))}
        {jump.people.length ? <SectionHeader>People</SectionHeader> : null}
        {jump.people.map((m) => (
          <ListRow
            key={m.userId}
            title={m.displayName}
            subtitle={memberSubtitle(m)}
            left={<Avatar name={m.displayName} url={m.avatarUrl} size={28} online={!!state.online[m.userId]} />}
            onPress={() => router.push(`/profile/${m.userId}`)}
          />
        ))}
      </ScrollView>
    );
  } else if (!term) {
    body = (
      <FlatList
        {...listProps}
        data={recent}
        keyExtractor={(r) => r}
        ListHeaderComponent={
          recent.length ? (
            <SectionHeader
              right={
                <Pressable onPress={() => (setRecent([]), kv.set(recentKey, null))} accessibilityRole="button" hitSlop={10}>
                  <Text style={{ color: t.link, fontSize: 14, fontWeight: '700' }}>Clear</Text>
                </Pressable>
              }
            >
              Recent searches
            </SectionHeader>
          ) : undefined
        }
        renderItem={({ item }) => <ListRow icon="clock" title={item} onPress={() => run(item)} />}
        ListEmptyComponent={
          <EmptyState icon="search" title="Search everything" body="Jump to a channel or person, or search messages and files. Try filters like from:@ada, in:#design, has:file or during:march." />
        }
      />
    );
  } else if (loading && (!data || data.tab !== tab)) {
    body = <ActivityIndicator style={{ margin: 24 }} color={t.accentInk} />;
  } else if (data && data.tab === 'messages') {
    body = (
      <FlatList
        {...listProps}
        data={data.results}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        keyExtractor={(r) => r.message.id}
        ListEmptyComponent={<EmptyState icon="message-square" title="No messages found" body="Try fewer words, or remove a filter." />}
        renderItem={({ item }) => {
          const m = item.message;
          const author = state.members[m.userId];
          const ch = state.channels.find((c) => c.id === m.channelId);
          const where = ch
            ? ch.kind === 'public' || ch.kind === 'private'
              ? `#${ch.name}`
              : channelLabel(ch, state.members, meId)
            : /^[0-9a-f-]{36}/.test(item.channelName)
              ? 'Direct message'
              : `#${item.channelName}`;
          return (
            <Pressable
              onPress={() => router.push(m.parentId ? `/thread/${m.parentId}?focus=${m.id}` : `/channel/${m.channelId}?focus=${m.id}`)}
              accessibilityRole="button"
              style={({ pressed }) => [s.result, { borderBottomColor: t.border }, pressed && { backgroundColor: t.surface }]}
            >
              <Text style={{ color: t.muted, fontSize: 13, fontWeight: '700', marginBottom: 6 }} numberOfLines={1}>
                {where}
                {m.parentId ? ' · thread' : ''}
              </Text>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Avatar name={author?.displayName ?? '?'} url={author?.avatarUrl} size={36} />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15 }} numberOfLines={1}>
                    <Text style={{ fontWeight: '900' }}>{author?.displayName ?? 'Someone'}</Text>
                    <Text style={{ color: t.muted, fontSize: 12 }}>{`  ${relative(m.createdAt)}`}</Text>
                  </Text>
                  <Highlighted
                    text={plainText(previewBody(m), state.members) || m.attachments.map((a) => a.filename).join(', ')}
                    terms={data.terms}
                    style={{ color: t.text, fontSize: 15, lineHeight: 21, marginTop: 1 }}
                  />
                  {m.sharedMessageId ? <MessageRefs message={{ ...m, unfurls: [] }} members={state.members} /> : null}
                </View>
              </View>
            </Pressable>
          );
        }}
      />
    );
  } else if (data && data.tab === 'files') {
    body = (
      <FlatList
        {...listProps}
        data={data.files}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        keyExtractor={(f) => f.attachment.id}
        ListEmptyComponent={<EmptyState icon="file" title="No files found" body="Search matches file names, the message they were shared with, and text inside PDF, Word, text and Markdown files." />}
        renderItem={({ item }) => <FileRow file={item} terms={data.terms} onDeleted={(id) => setData({ ...data, files: data.files.filter((f) => f.attachment.id !== id) })} />}
      />
    );
  } else if (data && data.tab === 'channels') {
    body = (
      <FlatList
        {...listProps}
        data={data.channels}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        keyExtractor={(c) => c.id}
        ListEmptyComponent={<EmptyState icon="hash" title="No channels match" />}
        renderItem={({ item: c }) => (
          <ListRow
            title={c.name}
            left={<View style={{ width: 28, alignItems: 'center' }}><ChannelIcon channel={c} size={22} /></View>}
            subtitle={`${c.isMember ? 'Joined · ' : ''}${c.memberCount ?? 0} members${c.topic || c.description ? ` · ${c.topic || c.description}` : ''}`}
            onPress={() => router.push(`/channel/${c.id}`)}
          />
        )}
      />
    );
  } else if (data && data.tab === 'collab') {
    body = (
      <FlatList
        {...listProps}
        data={data.hits}
        keyExtractor={(h) => `${h.kind}:${h.id}`}
        ListEmptyComponent={<EmptyState icon="file-text" title="No canvases or lists match" body="Search finds canvas text, list titles and list items you can open." />}
        renderItem={({ item: h }) => (
          <ListRow
            icon={h.kind === 'canvas' ? 'file-text' : h.kind === 'list' ? 'list' : 'check-square'}
            title={h.title}
            subtitle={[h.kind === 'list_item' && h.listTitle ? `In ${h.listTitle}` : null, h.snippet || null].filter(Boolean).join(' · ') || relative(h.updatedAt)}
            onPress={() => router.push((h.kind === 'canvas' ? `/canvas/${h.id}` : `/list/${h.kind === 'list_item' ? h.listId : h.id}`) as never)}
          />
        )}
      />
    );
  } else if (data && data.tab === 'people') {
    body = (
      <FlatList
        {...listProps}
        data={data.members}
        onEndReached={loadMore}
        onEndReachedThreshold={0.5}
        keyExtractor={(m) => m.userId}
        ListEmptyComponent={<EmptyState icon="users" title="No one matches" />}
        renderItem={({ item: m }) => (
          <ListRow
            left={<Avatar name={m.displayName} url={m.avatarUrl} size={36} online={!!state.online[m.userId]} />}
            title={m.displayName}
            subtitle={memberSubtitle(m)}
            onPress={() => router.push(`/profile/${m.userId}`)}
          />
        )}
      />
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={[s.header, { backgroundColor: t.bg, paddingTop: insets.top + 8 }]}>
        <IconButton icon="chevron-left" size={24} tone="frame" accessibilityLabel="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace('/home'))} />
        <View style={[s.field, { backgroundColor: t.chip, borderColor: t.line }]}>
          <Icon name="search" size={16} color={t.onFrameMuted} />
          <TextInput
            value={q}
            onChangeText={setQ}
            autoFocus
            placeholder="Jump to anything"
            placeholderTextColor={t.onFrameMuted}
            returnKeyType="search"
            onSubmitEditing={() => run(q)}
            autoCorrect={false}
            autoCapitalize="none"
            accessibilityLabel="Jump to or search"
            style={{ flex: 1, color: t.onFrame, fontSize: 16, paddingVertical: 8 }}
          />
          {q ? (
            <Pressable onPress={() => run('')} accessibilityRole="button" accessibilityLabel="Clear search" hitSlop={10}>
              <Icon name="x-circle" size={18} color={t.onFrameMuted} />
            </Pressable>
          ) : null}
        </View>
      </View>
      {term && !typing ? (
        <>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={[s.tabs, { flexGrow: 0, borderBottomColor: t.border }]} accessibilityRole="tablist">
            {TABS.map((x) => {
              const on = tab === x.value;
              return (
                <Pressable key={x.value} onPress={() => setTab(x.value)} accessibilityRole="tab" accessibilityState={{ selected: on }} style={s.tab}>
                  <Text style={{ fontSize: 15, fontWeight: on ? '800' : '600', color: on ? t.text : t.muted }}>{x.label}</Text>
                  <View style={[s.underline, { backgroundColor: on ? t.text : 'transparent' }]} />
                </Pressable>
              );
            })}
          </ScrollView>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={s.chips} keyboardShouldPersistTaps="handled">
            {chips.map((c) => (
              <Chip key={c.raw} label={c.raw} selected onRemove={() => run(removeSearchToken(term, c.raw))} accessibilityLabel={`Remove filter ${c.raw}`} />
            ))}
            {QUICK.filter((x) => !chips.some((c) => c.raw === x)).map((x) => (
              <Chip key={x} label={x} icon="plus" onPress={() => run(`${term} ${x}`)} accessibilityLabel={`Add filter ${x}`} />
            ))}
          </ScrollView>
        </>
      ) : null}
      {error || invalid.length ? (
        <View style={{ paddingHorizontal: 16, paddingTop: 4 }}>
          <ErrorText>{error}</ErrorText>
          {invalid.length ? <Text style={{ color: t.muted, fontSize: 13, marginBottom: 6 }}>Didn’t understand {invalid.join(', ')}</Text> : null}
        </View>
      ) : null}
      {body}
    </View>
  );
}

const s = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, paddingRight: 16, paddingBottom: 10, gap: 4 },
  field: { flex: 1, height: 42, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12 },
  tabs: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth, paddingHorizontal: 8 },
  tab: { paddingHorizontal: 10, paddingTop: 12, alignItems: 'center', minHeight: 44 },
  underline: { height: 3, borderRadius: 2, alignSelf: 'stretch', marginTop: 9 },
  chips: { gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  result: { paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
});
