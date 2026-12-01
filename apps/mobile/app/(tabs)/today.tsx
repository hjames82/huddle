import React, { useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { formatWhen, INBOX_SNOOZE_PRESETS, inboxFilterOf, parseWhen, type InboxItem, type InboxTarget } from '@huddle/shared';
import { channelLabel, useStore } from '../../src/store';
import { useCommands } from '../../src/commands';
import { useInbox } from '../../src/inbox';
import { useTheme } from '../../src/theme';
import { plainText } from '../../src/notifications';
import { shortWhen } from '../../src/time';
import { useActivityBadge } from '../../src/activity';
import { dueText } from '../../src/actions';
import { SwipeRow, useSwipeGuard } from '../../src/components/SwipeRow';
import { SummarySheet } from '../../src/components/AiSummary';
import { DmAvatar } from '../../src/components/ConversationRow';
import {
  ActionSheet,
  Avatar,
  Badge,
  Button,
  ChannelIcon,
  Chip,
  Icon,
  IconButton,
  JumpField,
  Pill,
  Sheet,
  TabHeader,
  Text,
  TextField,
  Tile,
  type IconName,
} from '../../src/components/ui';
import { OnboardingChecklist } from '../../src/polish/Onboarding';
import { TwoPane } from '../../src/layout/TwoPane';
import { useOpenDetail, useSelectedDetail, type DetailTarget } from '../../src/layout/panes';

/** Opens an item: conversations and threads in the detail pane on wide windows, else as screens. */
function useOpenTarget() {
  const openDetail = useOpenDetail();
  return (t: InboxTarget) => {
    switch (t.type) {
      case 'channel':
        return openDetail({ kind: 'channel', id: t.channelId, focus: t.messageId ?? undefined });
      case 'thread':
        return openDetail({ kind: 'thread', id: t.threadId, focus: t.messageId ?? undefined });
      case 'reminders':
        return router.push('/reminders');
      case 'path':
        return router.push(t.path as never);
    }
  };
}

function isOpen(sel: DetailTarget | null, t: InboxTarget): boolean | undefined {
  if (!sel) return undefined;
  return (t.type === 'channel' && sel.kind === 'channel' && sel.id === t.channelId) || (t.type === 'thread' && sel.kind === 'thread' && sel.id === t.threadId);
}

const KIND_ICON: Record<string, IconName> = { dm: 'message-circle', mention: 'at-sign', thread: 'message-square', reminder: 'clock', action_item: 'check-square' };

/**
 * v2 triage chips. "Needs you" = things that wait on you (actions, replies asked of you,
 * mentions, DMs, reminders); "Messages" = DMs and thread replies. Snoozed stays as the last chip.
 */
type TodayFilter = 'needs' | 'mentions' | 'messages' | 'all' | 'snoozed';
const TODAY_FILTERS: { value: TodayFilter; label: string }[] = [
  { value: 'needs', label: 'Needs you' },
  { value: 'mentions', label: 'Mentions' },
  { value: 'messages', label: 'Messages' },
  { value: 'all', label: 'All' },
  { value: 'snoozed', label: 'Snoozed' },
];
function matchesToday(i: InboxItem, f: TodayFilter) {
  const k = inboxFilterOf(i);
  if (f === 'all' || f === 'snoozed') return true;
  if (f === 'mentions') return k === 'mentions';
  if (f === 'messages') return k === 'dms' || k === 'threads';
  return k === 'actions' || k === 'mentions' || k === 'dms' || k === 'reminders';
}

/** Due date an action item carries in its subtitle ("… · due 2026-12-03"). */
function dueOf(i: InboxItem): Date | null {
  const m = /due (\d{4}-\d{2}-\d{2})/.exec(i.subtitle);
  return m ? new Date(`${m[1]}T12:00:00`) : null;
}

/** The tag pill on a Today row: Action · due Fri / Overdue (hot), Needs reply (accent), @you. */
function tagOf(i: InboxItem): { label: string; tone: 'hot' | 'accent' | 'muted' } | null {
  if (i.kind === 'action_item') {
    if (i.reason === 'reply') return { label: 'Needs reply', tone: 'accent' };
    const due = dueOf(i);
    if (/^Overdue/.test(i.title)) return { label: due ? `Overdue · ${dueText(due, new Date(), true)}` : 'Overdue', tone: 'hot' };
    return { label: due ? `Action · due ${dueText(due, new Date(), true)}` : 'Action', tone: 'hot' };
  }
  if (i.kind === 'mention') return { label: i.reason === 'here' || i.reason === 'channel' ? `@${i.reason}` : '@you', tone: 'muted' };
  if (i.returnedFromSnooze) return { label: 'Back', tone: 'accent' };
  return null;
}

/** Today: everything waiting for you. Swipe right = Done, left = Snooze; long-press for more. */
export default function Today() {
  return (
    <TwoPane paneKey="today" emptyIcon="sun" emptyTitle="Nothing open" emptyBody="Pick something from Today to read and reply here.">
      <TodayList />
    </TwoPane>
  );
}

function TodayList() {
  const t = useTheme();
  const openTarget = useOpenTarget();
  const { state } = useStore();
  const cx = useCommands();
  const activity = useActivityBadge();
  const { items, snoozed, loaded, ai, reload, done, snooze, restore } = useInbox();
  const [filter, setFilter] = useState<TodayFilter>('needs');
  const [refreshing, setRefreshing] = useState(false);
  const [snoozeFor, setSnoozeFor] = useState<InboxItem | null>(null);
  const [customFor, setCustomFor] = useState<InboxItem | null>(null);
  const [menuFor, setMenuFor] = useState<InboxItem | null>(null);
  const [phrase, setPhrase] = useState('');
  const [catchUp, setCatchUp] = useState(false);

  const showSnoozed = filter === 'snoozed';
  const list = useMemo(() => (showSnoozed ? snoozed : items.filter((i) => matchesToday(i, filter))), [items, snoozed, filter, showSnoozed]);
  const counts = useMemo(() => {
    const c: Record<TodayFilter, number> = { needs: 0, mentions: 0, messages: 0, all: items.length, snoozed: snoozed.length };
    for (const i of items) for (const f of ['needs', 'mentions', 'messages'] as const) if (matchesToday(i, f)) c[f]++;
    return c;
  }, [items, snoozed]);
  const filters = TODAY_FILTERS.filter((f) => f.value !== 'snoozed' || counts.snoozed > 0 || filter === 'snoozed');
  const actionsThisWeek = useMemo(() => {
    const week = Date.now() + 7 * 86_400_000;
    return items.filter((i) => i.kind === 'action_item' && i.reason !== 'reply' && (dueOf(i)?.getTime() ?? Infinity) <= week).length;
  }, [items]);
  const customAt = phrase.trim() ? parseWhen(phrase, new Date(), cx.tz)?.at ?? null : null;
  const today = new Date().toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  const summary = !loaded
    ? null
    : counts.needs === 0
      ? items.length
        ? `Nothing needs you · ${items.length} to catch up on`
        : 'You’re all caught up'
      : `${counts.needs} ${counts.needs === 1 ? 'thing needs' : 'things need'} you${actionsThisWeek ? ` · ${actionsThisWeek} ${actionsThisWeek === 1 ? 'action' : 'actions'} due this week` : ''}`;

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <TabHeader
        title="Today"
        eyebrow={today}
        detail={summary}
        right={
          <>
            {ai.enabled ? <IconButton icon="zap" accessibilityLabel="Catch me up: summarize everything unread" onPress={() => setCatchUp(true)} /> : null}
            <IconButton icon="bell" accessibilityLabel={activity ? `Activity, ${activity} new` : 'Activity'} badge={activity} onPress={() => router.navigate('/activity')} />
          </>
        }
      >
        <JumpField />
      </TabHeader>
      <View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.filters} accessibilityRole="tablist">
          {filters.map((f) => (
            <Chip
              key={f.value}
              label={f.value === 'all' || !counts[f.value] ? f.label : `${f.label} ${counts[f.value]}`}
              selected={filter === f.value}
              onPress={() => setFilter(f.value)}
            />
          ))}
        </ScrollView>
      </View>
      <FlatList
        data={list}
        keyExtractor={(i) => i.key}
        contentContainerStyle={{ paddingBottom: 24 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            tintColor={t.accentInk}
            onRefresh={async () => {
              setRefreshing(true);
              await reload();
              setRefreshing(false);
            }}
          />
        }
        ListEmptyComponent={
          !loaded ? undefined : showSnoozed ? (
            <Empty icon="clock" title="Nothing snoozed" body="Swipe an item to the left to snooze it." />
          ) : filter !== 'all' && items.length ? (
            <Empty
              icon="check"
              title={filter === 'needs' ? 'Nothing needs you' : 'Nothing here'}
              body={filter === 'needs' ? 'No actions, mentions or DMs are waiting on you.' : 'Nothing of this kind is waiting for you.'}
              action={{ label: `Show all ${items.length}`, onPress: () => setFilter('all') }}
            />
          ) : (
            <View style={s.caught} accessibilityRole="summary">
              <View style={[s.caughtMark, { backgroundColor: t.accentSoft }]}>
                <Icon name="check" size={28} color={t.accentText} />
              </View>
              <Text style={{ fontSize: 22, fontWeight: '800', color: t.text, letterSpacing: -0.3 }}>All caught up</Text>
              <Text style={{ fontSize: 15, lineHeight: 21, color: t.muted, textAlign: 'center' }}>
                You’ve read your DMs and mentions, and dealt with your actions and reminders. New things show up here as they come in.
              </Text>
              {snoozed.length ? <Button title={`${snoozed.length} snoozed`} kind="ghost" size="sm" icon="clock" onPress={() => setFilter('snoozed')} /> : null}
            </View>
          )
        }
        ListFooterComponent={
          <>
            {list.length ? (
              <View style={[s.hint, { borderColor: t.line }]}>
                <Icon name="check" size={15} color={t.muted} />
                <Text style={{ color: t.muted, fontSize: 12, flex: 1 }}>Swipe right for Done · swipe left to Snooze · long-press for more</Text>
              </View>
            ) : null}
            {/* polish: first-run checklist for new workspace owners (below the triage list in v2) */}
            <OnboardingChecklist />
          </>
        }
        renderItem={({ item: i }) => {
          const row = <TodayRow item={i} onLongPress={() => setMenuFor(i)} />;
          return showSnoozed ? (
            <SwipeRow radius={16} inset={8} onSwipeRight={() => restore([i.key])} right={{ label: 'Unsnooze', icon: 'rotate-ccw' }}>
              {row}
            </SwipeRow>
          ) : (
            <SwipeRow radius={16} inset={8} onSwipeRight={() => done([i.key])} onSwipeLeft={() => setSnoozeFor(i)}>
              {row}
            </SwipeRow>
          );
        }}
      />

      <ActionSheet
        visible={!!menuFor}
        onClose={() => setMenuFor(null)}
        title={menuFor ? rowTitle(menuFor, state) : undefined}
        actions={
          menuFor
            ? showSnoozed
              ? [
                  { label: 'Open', icon: 'arrow-right', onPress: () => openTarget(menuFor.target) },
                  { label: 'Unsnooze', icon: 'rotate-ccw', onPress: () => void restore([menuFor.key]) },
                ]
              : [
                  { label: 'Open', icon: 'arrow-right', onPress: () => openTarget(menuFor.target) },
                  { label: 'Done', icon: 'check', onPress: () => void done([menuFor.key]) },
                  { label: 'Snooze…', icon: 'clock', onPress: () => setTimeout(() => setSnoozeFor(menuFor), 250) },
                ]
            : []
        }
      />
      <ActionSheet
        visible={!!snoozeFor}
        onClose={() => setSnoozeFor(null)}
        title="Snooze until…"
        actions={[
          ...INBOX_SNOOZE_PRESETS.map((p) => ({ label: p.label, icon: 'clock' as const, onPress: () => snoozeFor && void snooze([snoozeFor.key], { preset: p.value }) })),
          {
            label: 'Custom…',
            icon: 'calendar' as const,
            onPress: () => {
              const it = snoozeFor;
              setPhrase('');
              setTimeout(() => setCustomFor(it), 250);
            },
          },
        ]}
      />
      <Sheet visible={!!customFor} onClose={() => setCustomFor(null)} title="Snooze until">
        <View style={{ paddingHorizontal: 20 }}>
          <TextField
            label="When?"
            placeholder="tomorrow at 3pm, friday, in 2 hours"
            value={phrase}
            onChangeText={setPhrase}
            autoFocus
            hint={customAt ? `${formatWhen(customAt)} (${cx.tz.replace(/_/g, ' ')})` : phrase.trim() ? 'Not sure when that is yet…' : undefined}
          />
          <Button
            title="Snooze"
            disabled={!customAt || customAt.getTime() <= Date.now()}
            onPress={() => {
              if (customFor && customAt) void snooze([customFor.key], { until: customAt.toISOString() });
              setCustomFor(null);
            }}
          />
        </View>
      </Sheet>
      <SummarySheet visible={catchUp} onClose={() => setCatchUp(false)} scope={{ scope: 'today' }} title="Your catch-up" />
    </View>
  );
}

type StoreState = ReturnType<typeof useStore>['state'];

/** Conversation the item is about (spaces show the space; DMs and others the person or title). */
function rowTitle(i: InboxItem, state: StoreState) {
  const ch = i.channelId ? state.channels.find((c) => c.id === i.channelId) : undefined;
  if (ch && (ch.kind === 'public' || ch.kind === 'private')) return i.kind === 'thread' ? `Thread in ${ch.name}` : ch.name;
  if (ch) return channelLabel(ch, state.members, state.user?.id);
  const actor = i.actorId ? state.members[i.actorId] : undefined;
  return actor && i.kind !== 'reminder' ? actor.displayName : i.title;
}

function TodayRow({ item: i, onLongPress }: { item: InboxItem; onLongPress: () => void }) {
  const t = useTheme();
  const openTarget = useOpenTarget();
  const selected = isOpen(useSelectedDetail(), i.target);
  const { state } = useStore();
  const wasSwiped = useSwipeGuard();
  const actor = i.actorId ? state.members[i.actorId] : undefined;
  const ch = i.channelId ? state.channels.find((c) => c.id === i.channelId) : undefined;
  const space = ch && (ch.kind === 'public' || ch.kind === 'private') ? ch : undefined;
  const title = rowTitle(i, state);
  const tag = tagOf(i);
  const text = i.kind === 'reminder' ? i.preview : plainText(i.preview, state.members);
  const who = actor && (space || ch?.kind === 'group_dm') ? `${actor.displayName.split(' ')[0]}: ` : '';
  const strong = i.kind === 'action_item' || i.kind === 'dm';
  const showSub = i.kind === 'thread' || i.kind === 'reminder' || !FILTERED_KINDS.has(i.kind);
  return (
    <Pressable
      onPress={() => !wasSwiped() && openTarget(i.target)}
      onLongPress={() => !wasSwiped() && onLongPress()}
      accessibilityRole="button"
      accessibilityLabel={`${title}${tag ? `, ${tag.label}` : ''}. ${i.subtitle}. ${text}`}
      accessibilityHint="Opens it. Swipe right for Done, left to snooze."
      accessibilityState={selected !== undefined ? { selected } : undefined}
      style={({ pressed }) => [s.row, selected ? { backgroundColor: t.navActive } : pressed && { backgroundColor: t.surface }]}
    >
      <View style={{ width: 40, height: 40 }}>
        {space ? (
          <ChannelIcon channel={space} size={40} />
        ) : ch && ch.kind !== 'public' && ch.kind !== 'private' && i.kind !== 'action_item' ? (
          <DmAvatar channel={ch} size={40} />
        ) : actor && i.kind !== 'reminder' ? (
          <Avatar name={actor.displayName} url={actor.avatarUrl} size={40} />
        ) : (
          <Tile size={40} icon={KIND_ICON[i.kind] ?? 'inbox'} iconColor={t.muted} />
        )}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={s.line}>
          <Text style={{ flexShrink: 1, fontSize: 15, fontWeight: '800', color: t.text }} numberOfLines={1}>
            {title}
          </Text>
          {tag ? <Pill label={tag.label} tone={tag.tone} /> : null}
          <View style={{ flex: 1 }} />
          {i.count > 1 ? <Badge count={i.count} strong={false} small /> : null}
          <Text style={{ fontSize: 12, color: t.muted }}>{i.snoozedUntil ? `Until ${formatWhen(i.snoozedUntil)}` : shortWhen(i.activityAt)}</Text>
        </View>
        <Text style={{ fontSize: 14, lineHeight: 20, color: strong ? t.text : t.muted, marginTop: 2 }} numberOfLines={2}>
          {who}
          {text}
        </Text>
        {showSub ? (
          <Text style={{ fontSize: 12, color: t.muted, marginTop: 2 }} numberOfLines={1}>
            {i.subtitle}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}
const FILTERED_KINDS = new Set(['dm', 'mention', 'action_item']);

function Empty({ icon, title, body, action }: { icon: IconName; title: string; body: string; action?: { label: string; onPress: () => void } }) {
  const t = useTheme();
  return (
    <View style={s.caught}>
      <View style={[s.caughtMark, { backgroundColor: t.chip }]}>
        <Icon name={icon} size={24} color={t.muted} />
      </View>
      <Text style={{ fontSize: 18, fontWeight: '800', color: t.text }}>{title}</Text>
      <Text style={{ fontSize: 15, lineHeight: 21, color: t.muted, textAlign: 'center' }}>{body}</Text>
      {action ? <Button title={action.label} kind="secondary" size="sm" onPress={action.onPress} style={{ marginTop: 6 }} /> : null}
    </View>
  );
}

const s = StyleSheet.create({
  filters: { gap: 8, paddingHorizontal: 16, paddingBottom: 10 },
  row: { flexDirection: 'row', gap: 12, paddingHorizontal: 12, paddingVertical: 12, borderRadius: 16 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  caught: { alignItems: 'center', gap: 8, paddingHorizontal: 32, paddingVertical: 48 },
  caughtMark: { width: 60, height: 60, borderRadius: 30, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  hint: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 20, marginTop: 14, padding: 12, borderRadius: 14, borderWidth: 1, borderStyle: 'dashed' },
});
