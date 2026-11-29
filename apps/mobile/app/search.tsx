import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, View } from 'react-native';
import { Text } from '../src/ui/Text';
import { router } from 'expo-router';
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
} from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { channelLabel, useStore } from '../src/store';
import { useTheme } from '../src/theme';
import { plainText } from '../src/notifications';
import { relative } from '../src/time';
import { kv } from '../src/storage';
import { Avatar, Empty, ErrorText, Field, Row, Segmented } from '../src/components/ui';
import { FileRow, Highlighted, memberSubtitle } from '../src/components/PeopleUI';

const QUICK = ['from:me', 'to:me', 'has:link', 'has:file', 'has:image', 'is:thread', 'is:saved', 'during:today'];
const MAX_RECENT = 8;

type Results =
  | { tab: 'messages'; results: SearchResult[]; terms: string[]; invalid: string[] }
  | { tab: 'files'; files: FileItem[]; terms: string[]; invalid: string[] }
  | { tab: 'channels'; channels: Channel[] }
  | { tab: 'people'; members: Member[] };

export default function Search() {
  const t = useTheme();
  const { state } = useStore();
  const wid = state.workspace?.id;
  const meId = state.user?.id;
  const [q, setQ] = useState('');
  const [term, setTerm] = useState('');
  const [tab, setTab] = useState<SearchTab>('messages');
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
    api
      .searchAll(wid, tab, term, { tz: detectTimeZone() ?? undefined })
      .then((r) => live && setData({ tab, ...(r as any) }))
      .catch((e) => live && setError(errorMessage(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [wid, term, tab]);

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
  const chip = (label: string, on: boolean, onPress: () => void, a11y?: string) => (
    <Pressable
      key={label}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11y ?? label}
      style={{ borderWidth: 1, borderColor: on ? t.accent : t.border, backgroundColor: on ? t.accentSoft : t.surface, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5 }}
    >
      <Text style={{ color: on ? t.accent : t.text, fontSize: 13, fontWeight: on ? '600' : '400' }}>{label}</Text>
    </Pressable>
  );

  const listProps = { keyboardShouldPersistTaps: 'handled' as const, style: { flex: 1 } };
  let body: React.ReactNode = null;
  if (!term) {
    body = (
      <FlatList
        {...listProps}
        data={recent}
        keyExtractor={(r) => r}
        ListHeaderComponent={recent.length ? <Text style={{ color: t.muted, fontSize: 12, fontWeight: '700', paddingHorizontal: 16, paddingTop: 12 }}>RECENT SEARCHES</Text> : undefined}
        renderItem={({ item }) => <Row title={item} left={<Text>🕘</Text>} onPress={() => run(item)} />}
        ListEmptyComponent={<Empty title="Search everything" body="Try words plus filters like from:@ada, in:#design, has:file, before:2026-03-01 or during:march." />}
        ListFooterComponent={
          recent.length ? (
            <Pressable onPress={() => (setRecent([]), kv.set(recentKey, null))} style={{ padding: 16 }} accessibilityRole="button">
              <Text style={{ color: t.accent }}>Clear recent searches</Text>
            </Pressable>
          ) : undefined
        }
      />
    );
  } else if (loading && (!data || data.tab !== tab)) {
    body = <ActivityIndicator style={{ margin: 24 }} color={t.accent} />;
  } else if (data && data.tab === 'messages') {
    body = (
      <FlatList
        {...listProps}
        data={data.results}
        keyExtractor={(r) => r.message.id}
        ListEmptyComponent={<Empty title="No messages found" body="Try fewer words, or remove a filter." />}
        renderItem={({ item }) => {
          const m = item.message;
          const author = state.members[m.userId];
          const ch = state.channels.find((c) => c.id === m.channelId);
          const where = ch
            ? ch.kind === 'public' || ch.kind === 'private'
              ? `#${ch.name}`
              : channelLabel(ch, state.members, meId)
            : /^[0-9a-f-]{36}/.test(item.channelName)
              ? 'DM'
              : `#${item.channelName}`;
          return (
            <Pressable
              onPress={() => router.push(m.parentId ? `/thread/${m.parentId}` : `/channel/${m.channelId}`)}
              style={({ pressed }) => ({ flexDirection: 'row', paddingHorizontal: 16, paddingVertical: 10, backgroundColor: pressed ? t.surface : 'transparent' })}
            >
              <Avatar name={author?.displayName ?? '?'} url={author?.avatarUrl} size={32} />
              <View style={{ flex: 1, marginLeft: 10 }}>
                <Text style={{ color: t.muted, fontSize: 12 }}>
                  <Text style={{ color: t.text, fontWeight: '700', fontSize: 14 }}>{author?.displayName ?? 'Someone'}</Text> · {where}
                  {m.parentId ? ' · thread' : ''} · {relative(m.createdAt)}
                </Text>
                <Highlighted
                  text={plainText(m.body, state.members) || m.attachments.map((a) => `📎 ${a.filename}`).join(' ')}
                  terms={data.terms}
                  style={{ color: t.text, fontSize: 15, marginTop: 2 }}
                />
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
        keyExtractor={(f) => f.attachment.id}
        ListEmptyComponent={<Empty title="No files found" body="Search matches file names and the message they were shared with." />}
        renderItem={({ item }) => <FileRow file={item} terms={data.terms} onDeleted={(id) => setData({ ...data, files: data.files.filter((f) => f.attachment.id !== id) })} />}
      />
    );
  } else if (data && data.tab === 'channels') {
    body = (
      <FlatList
        {...listProps}
        data={data.channels}
        keyExtractor={(c) => c.id}
        ListEmptyComponent={<Empty title="No channels match" />}
        renderItem={({ item: c }) => (
          <Row
            title={`${c.kind === 'private' ? '🔒' : '#'} ${c.name}`}
            subtitle={`${c.isMember ? '✓ Joined · ' : ''}${c.memberCount ?? 0} members${c.topic || c.description ? ` · ${c.topic || c.description}` : ''}`}
            onPress={() => router.push(`/channel/${c.id}`)}
          />
        )}
      />
    );
  } else if (data && data.tab === 'people') {
    body = (
      <FlatList
        {...listProps}
        data={data.members}
        keyExtractor={(m) => m.userId}
        ListEmptyComponent={<Empty title="No one matches" />}
        renderItem={({ item: m }) => (
          <Row
            left={<Avatar name={m.displayName} url={m.avatarUrl} size={32} online={!!state.online[m.userId]} />}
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
      <View style={{ padding: 12, paddingBottom: 0 }}>
        <Field
          value={q}
          onChangeText={setQ}
          placeholder="Search messages, files, channels, people"
          returnKeyType="search"
          onSubmitEditing={() => run(q)}
          autoCorrect={false}
          autoCapitalize="none"
          clearButtonMode="while-editing"
          accessibilityLabel="Search"
        />
        {term ? (
          <Segmented
            value={tab}
            onChange={setTab}
            options={[
              { label: 'Messages', value: 'messages' },
              { label: 'Files', value: 'files' },
              { label: 'Channels', value: 'channels' },
              { label: 'People', value: 'people' },
            ]}
          />
        ) : null}
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flexGrow: 0 }}
        contentContainerStyle={{ gap: 6, paddingHorizontal: 12, paddingVertical: 10 }}
        keyboardShouldPersistTaps="handled"
      >
        {chips.map((c) => chip(`${c.raw} ✕`, true, () => run(removeSearchToken(term, c.raw)), `Remove filter ${c.raw}`))}
        {QUICK.filter((x) => !chips.some((c) => c.raw === x)).map((x) => chip(`＋ ${x}`, false, () => run(`${term || q} ${x}`), `Add filter ${x}`))}
      </ScrollView>
      <View style={{ paddingHorizontal: 12 }}>
        <ErrorText>{error}</ErrorText>
        {invalid.length ? <Text style={{ color: t.muted, fontSize: 12, marginBottom: 6 }}>Didn't understand {invalid.join(', ')}</Text> : null}
      </View>
      {body}
    </View>
  );
}
