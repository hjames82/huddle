import React, { useEffect, useState } from 'react';
import { Alert, Linking, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import {
  canClosePoll,
  extractCollabLinks,
  isPollClosed,
  isSafeBookmarkUrl,
  pollMyVotes,
  pollPercent,
  voteBlocker,
  type Bookmark,
  type BookmarksState,
  type CanvasNode,
  type Channel,
  type CollabCard,
  type CollabKind,
  type Member,
  type Message,
  type Poll,
  personName,
} from '@huddle/shared';
import { api, errorMessage } from './api';
import { subscribe } from './bus';
import { useStore } from './store';
import { useTheme, type Theme } from './theme';
import { Text } from './ui/Text';
import { Icon } from './ui/Icon';
import { CanvasImage } from './polish/CanvasImage';

/** Where canvases and lists open in the app. */
export const collabRoute = (kind: CollabKind, id: string) => (kind === 'canvas' ? `/canvas/${id}` : `/list/${id}`);

const keepMine = (next: Poll, prev: Poll | null): Poll => (next.myVotes === undefined && prev?.myVotes !== undefined ? { ...next, myVotes: prev.myVotes } : next);

// ======================================================================== polls

export function PollCard({ m }: { m: Message }) {
  const t = useTheme();
  const { state } = useStore();
  const meId = state.user?.id ?? '';
  const role = state.workspace?.role ?? 'member';
  const [poll, setPoll] = useState<Poll | null>(m.poll ?? null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setPoll((p) => (m.poll ? keepMine(m.poll, p) : p)), [m.poll]);
  useEffect(() => {
    if (!m.poll?.anonymous) return;
    let live = true;
    api.getPoll(m.workspaceId, m.id).then((r) => live && setPoll(r.poll)).catch(() => {});
    return () => {
      live = false;
    };
  }, [m.workspaceId, m.id, m.poll?.anonymous]);
  useEffect(() => subscribe('poll.updated', (p: { messageId: string; poll: Poll }) => p.messageId === m.id && setPoll((prev) => keepMine(p.poll, prev))), [m.id]);
  if (!poll) return null;
  const channel = state.channels.find((c) => c.id === m.channelId) ?? ({ isMember: false, isArchived: false } as Pick<Channel, 'isMember' | 'isArchived'>);
  const mine = pollMyVotes(poll, meId);
  const closed = isPollClosed(poll);
  const blocker = voteBlocker(poll, channel);

  async function vote(id: string) {
    if (blocker || busy) return;
    const next = mine.includes(id) ? mine.filter((x) => x !== id) : poll!.multiple ? [...mine, id] : [id];
    setBusy(true);
    try {
      setPoll((await api.votePoll(m.workspaceId, m.id, next)).poll);
    } catch (e) {
      Alert.alert('Could not vote', errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  const names = (ids?: string[]) => (ids ?? []).map((id) => personName(id, (x) => state.members[x]?.displayName)).join(', ');

  return (
    <View style={[s.card, { borderColor: t.border, backgroundColor: t.card }]} accessibilityLabel={`Poll: ${poll.question}`}>
      <View style={{ flexDirection: 'row', gap: 10, marginBottom: 8 }}>
        <View style={[s.pollIcon, { backgroundColor: t.accentSoft }]}>
          <Icon name="bar-chart-2" size={16} color={t.accentInk} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ fontWeight: '900', fontSize: 15, color: t.text }}>{poll.question}</Text>
          <Text style={{ color: t.muted, fontSize: 12 }}>
            {poll.multiple ? 'Choose any' : 'Choose one'}
            {poll.anonymous ? ' · Anonymous' : ''}
            {closed ? ' · Closed' : ''}
          </Text>
        </View>
      </View>
      {poll.options.map((o) => {
        const pct = pollPercent(poll, o);
        const chosen = mine.includes(o.id);
        return (
          <View key={o.id} style={{ marginBottom: 6 }}>
            <Pressable
              accessibilityRole={poll.multiple ? 'checkbox' : 'radio'}
              accessibilityState={{ checked: chosen, disabled: !!blocker }}
              accessibilityLabel={`${o.text}, ${o.count} votes`}
              onPress={() => vote(o.id)}
              style={({ pressed }) => [s.option, { borderColor: chosen ? t.accent : t.borderStrong, backgroundColor: t.bg, opacity: pressed ? 0.8 : 1 }]}
            >
              <View style={[StyleSheet.absoluteFill, { width: `${pct}%`, backgroundColor: t.accentSoft }]} />
              <View style={[s.check, poll.multiple && { borderRadius: 4 }, { borderColor: chosen ? t.accent : t.inputBorder, backgroundColor: chosen ? t.accent : 'transparent' }]}>
                {chosen ? <Icon name="check" size={12} color={t.onAccent} /> : null}
              </View>
              <Text style={{ flex: 1, color: t.text, fontSize: 15 }}>{o.text}</Text>
              <Text style={{ color: t.muted, fontSize: 13 }}>
                {o.count} · {pct}%
              </Text>
            </Pressable>
            {!poll.anonymous && o.voterIds?.length ? <Text style={{ color: t.muted, fontSize: 12, marginTop: 2, marginLeft: 4 }}>{names(o.voterIds)}</Text> : null}
          </View>
        );
      })}
      <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 2 }}>
        <Text style={{ color: t.muted, fontSize: 12, flex: 1 }}>
          {poll.voterCount} {poll.voterCount === 1 ? 'person' : 'people'} voted{blocker && !closed ? ` · ${blocker}` : ''}
        </Text>
        {canClosePoll(role, meId, poll) ? (
          <Pressable accessibilityRole="button" onPress={() => api.closePoll(m.workspaceId, m.id, !closed).then((r) => setPoll(r.poll)).catch((e) => Alert.alert('Error', errorMessage(e)))}>
            <Text style={{ color: t.accentInk, fontWeight: '700', fontSize: 13 }}>{closed ? 'Reopen' : 'Close poll'}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

// ======================================================================== link cards

export function CollabLinkCard({ wid, kind, id }: { wid: string; kind: CollabKind; id: string }) {
  const t = useTheme();
  const [card, setCard] = useState<CollabCard | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    api.collabCard(wid, kind, id).then((r) => live && setCard(r.card)).catch(() => live && setCard(null));
    return () => {
      live = false;
    };
  }, [wid, kind, id]);
  if (card === undefined) return null;
  return (
    <Pressable
      accessibilityRole="button"
      disabled={!card}
      onPress={() => router.push(collabRoute(kind, id))}
      style={({ pressed }) => [s.card, { borderColor: t.border, backgroundColor: t.card, flexDirection: 'row', alignItems: 'center', gap: 10, opacity: pressed ? 0.8 : 1 }]}
    >
      <View style={[s.pollIcon, { width: 36, height: 36, backgroundColor: card ? t.accentSoft : t.chip }]}>
        <Icon name={!card ? 'lock' : kind === 'canvas' ? 'file-text' : 'list'} size={18} color={card ? t.accentInk : t.muted} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ fontWeight: '900', color: t.text }} numberOfLines={1}>
          {card ? card.title : kind === 'canvas' ? 'Canvas' : 'List'}
        </Text>
        <Text style={{ color: t.muted, fontSize: 12 }} numberOfLines={2}>
          {card ? (card.snippet || (kind === 'canvas' ? 'Canvas' : `${card.itemCount ?? 0} items`)) : `You don’t have access to this ${kind}.`}
        </Text>
      </View>
      {card ? <Icon name="chevron-right" size={18} /> : null}
    </Pressable>
  );
}

/** Poll + canvas/list cards under a message. */
export function CollabEmbeds({ m }: { m: Message }) {
  const links = extractCollabLinks(m.body).filter((l) => l.workspaceId === m.workspaceId);
  if (!m.poll && !links.length) return null;
  return (
    <>
      {m.poll ? <PollCard m={m} /> : null}
      {links.map((l) => (
        <CollabLinkCard key={l.id} wid={m.workspaceId} kind={l.kind} id={l.id} />
      ))}
    </>
  );
}

// ======================================================================== bookmarks row

/**
 * Under the channel header: a row of pills — `leading` (Huddle, Summarize, Workflows), the
 * channel's Canvas, then its bookmarks (folders open a sheet).
 */
export function BookmarksRow({ channel, leading }: { channel: Channel; leading?: React.ReactNode }) {
  const t = useTheme();
  const { state } = useStore();
  const wid = state.workspace?.id ?? '';
  const [st, setSt] = useState<BookmarksState | null>(null);
  useEffect(() => {
    if (!wid) return;
    let live = true;
    api.bookmarks(wid, channel.id).then((r) => live && setSt(r)).catch(() => {});
    return () => {
      live = false;
    };
  }, [wid, channel.id]);
  useEffect(
    () => subscribe('bookmarks.updated', (p: { channelId: string; bookmarks: Bookmark[] }) => p.channelId === channel.id && setSt((s) => (s ? { ...s, bookmarks: p.bookmarks } : s))),
    [channel.id],
  );
  const open = (b: Bookmark) => {
    if (b.kind === 'link' && b.url && isSafeBookmarkUrl(b.url)) Linking.openURL(b.url).catch(() => {});
    else if ((b.kind === 'canvas' || b.kind === 'list') && b.refId) router.push(collabRoute(b.kind, b.refId));
    else if (b.kind === 'folder' && st) {
      const inside = st.bookmarks.filter((x) => x.parentId === b.id);
      Alert.alert(b.title, inside.length ? undefined : 'This folder is empty.', [...inside.slice(0, 8).map((x) => ({ text: x.title, onPress: () => open(x) })), { text: 'Close', style: 'cancel' as const }]);
    }
  };
  const openCanvas = async () => {
    try {
      const r = await api.channelCanvas(wid, channel.id);
      if (r.canvas) router.push(`/canvas/${r.canvas.id}`);
      else if (r.canCreate) {
        const c = await api.startChannelCanvas(wid, channel.id);
        router.push(`/canvas/${c.canvas.id}`);
      } else Alert.alert('No canvas yet', 'Nobody has started a canvas for this conversation.');
    } catch (e) {
      Alert.alert('Canvas unavailable', errorMessage(e));
    }
  };
  const top = st?.bookmarks.filter((b) => !b.parentId) ?? [];
  return (
    <View style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.line, backgroundColor: t.bg }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 12, paddingBottom: 10, paddingTop: 2, gap: 8, alignItems: 'center' }}>
        {leading}
        <BookmarkPill t={t} icon="file-text" label="Canvas" onPress={openCanvas} />
        {top.map((b) => (
          <BookmarkPill key={b.id} t={t} emoji={b.emoji} icon={b.kind === 'folder' ? 'folder' : b.kind === 'canvas' ? 'file-text' : b.kind === 'list' ? 'list' : 'link'} label={b.title} onPress={() => open(b)} />
        ))}
      </ScrollView>
    </View>
  );
}

function BookmarkPill({ t, icon, emoji, label, onPress }: { t: Theme; icon: React.ComponentProps<typeof Icon>['name']; emoji?: string | null; label: string; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [s.pill, { borderColor: t.line, backgroundColor: pressed ? t.chip : 'transparent' }]}>
      {emoji ? <Text style={{ fontSize: 13 }}>{emoji}</Text> : <Icon name={icon} size={14} color={t.text} />}
      <Text style={{ fontSize: 13, color: t.text, fontWeight: '700', maxWidth: 160 }} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

// ======================================================================== canvas renderer

/**
 * Native rendering of a canvas's JSON (read-only), with tappable checklists. Text only: links
 * open in the browser (http/https/mailto only), mentions are styled text.
 */
export function CanvasDocView({ doc, members, onToggleTask }: { doc: CanvasNode; members: Record<string, Member>; onToggleTask?: (index: number, checked: boolean) => void }) {
  const t = useTheme();
  let task = 0;
  const base = { color: t.text, fontSize: 16, lineHeight: 24 };

  const inline = (nodes: CanvasNode[] = []): React.ReactNode[] =>
    nodes.map((n, i) => {
      if (n.type === 'hardBreak') return <Text key={i}>{'\n'}</Text>;
      if (n.type === 'mention') {
        const hash = n.attrs?.mentionSuggestionChar === '#';
        const label = String(n.attrs?.label ?? (hash ? 'channel' : members[String(n.attrs?.id ?? '')]?.displayName ?? 'someone'));
        return (
          <Text key={i} style={{ color: t.mentionText, backgroundColor: t.mention, fontWeight: '700' }} onPress={hash && n.attrs?.id ? () => router.push(`/channel/${String(n.attrs!.id)}`) : undefined}>
            {hash ? '#' : '@'}
            {label}
          </Text>
        );
      }
      if (n.type !== 'text') return <Text key={i}>{inline(n.content)}</Text>;
      const marks = new Set((n.marks ?? []).map((m) => m.type));
      const href = n.marks?.find((m) => m.type === 'link')?.attrs?.href;
      const safe = typeof href === 'string' && /^(https?:|mailto:)/i.test(href) ? href : null;
      return (
        <Text
          key={i}
          onPress={safe ? () => Linking.openURL(safe).catch(() => {}) : undefined}
          style={[
            marks.has('bold') && { fontWeight: '900' },
            marks.has('italic') && { fontStyle: 'italic' },
            marks.has('strike') && { textDecorationLine: 'line-through' },
            marks.has('code') && { fontFamily: 'Courier', backgroundColor: t.code, color: t.codeText },
            safe ? { color: t.link } : null,
          ]}
        >
          {n.text}
        </Text>
      );
    });

  const block = (n: CanvasNode, key: number | string, depth = 0): React.ReactNode => {
    switch (n.type) {
      case 'heading': {
        const lvl = Number(n.attrs?.level ?? 1);
        return (
          <Text key={key} style={{ color: t.text, fontWeight: '900', fontSize: lvl === 1 ? 24 : lvl === 2 ? 20 : 17, lineHeight: lvl === 1 ? 30 : 26, marginTop: 10 }} accessibilityRole="header">
            {inline(n.content)}
          </Text>
        );
      }
      case 'paragraph':
        return (
          <Text key={key} style={base}>
            {inline(n.content)}
          </Text>
        );
      case 'bulletList':
      case 'orderedList':
        return (
          <View key={key} style={{ gap: 2 }}>
            {(n.content ?? []).map((li, i) => (
              <View key={i} style={{ flexDirection: 'row', gap: 8, paddingLeft: depth * 16 }}>
                <Text style={[base, { width: 20, textAlign: 'right' }]}>{n.type === 'orderedList' ? `${Number(n.attrs?.start ?? 1) + i}.` : '•'}</Text>
                <View style={{ flex: 1, gap: 2 }}>{(li.content ?? []).map((c, j) => block(c, j, depth + 1))}</View>
              </View>
            ))}
          </View>
        );
      case 'taskList':
        return (
          <View key={key} style={{ gap: 4 }}>
            {(n.content ?? []).map((li, i) => {
              const index = task++;
              const checked = !!li.attrs?.checked;
              return (
                <View key={i} style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start', paddingLeft: depth * 16 }}>
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked, disabled: !onToggleTask }}
                    accessibilityLabel="Checklist item"
                    disabled={!onToggleTask}
                    hitSlop={8}
                    onPress={() => onToggleTask?.(index, !checked)}
                    style={[s.task, { borderColor: checked ? t.accent : t.inputBorder, backgroundColor: checked ? t.accent : 'transparent' }]}
                  >
                    {checked ? <Icon name="check" size={13} color={t.onAccent} /> : null}
                  </Pressable>
                  <View style={{ flex: 1, opacity: checked ? 0.6 : 1 }}>{(li.content ?? []).map((c, j) => block(c, j, depth + 1))}</View>
                </View>
              );
            })}
          </View>
        );
      case 'blockquote':
        return (
          <View key={key} style={{ borderLeftWidth: 4, borderLeftColor: t.borderStrong, paddingLeft: 12, gap: 4 }}>
            {(n.content ?? []).map((c, j) => block(c, j, depth))}
          </View>
        );
      case 'codeBlock':
        return (
          <View key={key} style={{ backgroundColor: t.code, borderRadius: 8, padding: 10, borderWidth: StyleSheet.hairlineWidth, borderColor: t.border }}>
            <Text style={{ fontFamily: 'Courier', fontSize: 13, color: t.text }}>{(n.content ?? []).map((c) => c.text ?? '').join('')}</Text>
          </View>
        );
      case 'horizontalRule':
        return <View key={key} style={{ height: StyleSheet.hairlineWidth, backgroundColor: t.borderStrong, marginVertical: 10 }} />;
      case 'image':
        return <CanvasImage key={key} attrs={n.attrs} />; // polish: rendered with an authorized fetch
      case 'table':
        return (
          <ScrollView key={key} horizontal>
            <View style={{ borderWidth: StyleSheet.hairlineWidth, borderColor: t.borderStrong }}>
              {(n.content ?? []).map((row, r) => (
                <View key={r} style={{ flexDirection: 'row' }}>
                  {(row.content ?? []).map((cell, c) => (
                    <View key={c} style={{ width: 140, padding: 6, borderWidth: StyleSheet.hairlineWidth, borderColor: t.borderStrong, backgroundColor: cell.type === 'tableHeader' ? t.surface : t.bg }}>
                      {(cell.content ?? []).map((x, j) => block(x, j, 0))}
                    </View>
                  ))}
                </View>
              ))}
            </View>
          </ScrollView>
        );
      default:
        return <View key={key}>{(n.content ?? []).map((c, j) => block(c, j, depth))}</View>;
    }
  };

  return <View style={{ gap: 8 }}>{(doc.content ?? []).map((n, i) => block(n, i))}</View>;
}

const s = StyleSheet.create({
  card: { marginTop: 6, borderWidth: 1, borderRadius: 16, padding: 12 },
  pollIcon: { width: 28, height: 28, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  option: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40, paddingHorizontal: 10, borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  check: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, height: 34, borderRadius: 17, borderWidth: 1 },
  task: { width: 20, height: 20, borderRadius: 5, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  imagePh: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 12, borderRadius: 8 },
});
