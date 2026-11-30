import React, { useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import {
  formatWhen,
  INBOX_FILTERS,
  INBOX_SNOOZE_PRESETS,
  inboxFilterOf,
  matchesInboxFilter,
  parseWhen,
  type InboxFilter,
  type InboxItem,
  type InboxTarget,
} from '@huddle/shared';
import { useStore } from '../../src/store';
import { useCommands } from '../../src/commands';
import { useInbox } from '../../src/inbox';
import { useTheme } from '../../src/theme';
import { plainText } from '../../src/notifications';
import { shortWhen } from '../../src/time';
import { SwipeRow, useSwipeGuard } from '../../src/components/SwipeRow';
import { SummarySheet } from '../../src/components/AiSummary';
import { ActionSheet, Avatar, Button, Chip, IconButton, Icon, Sheet, TabHeader, Tag, Text, TextField, type IconName } from '../../src/components/ui';
import { OnboardingChecklist } from '../../src/polish/Onboarding';

const KIND_ICON: Record<string, IconName> = { dm: 'message-circle', mention: 'at-sign', thread: 'message-square', reminder: 'clock' };

function openTarget(t: InboxTarget) {
  switch (t.type) {
    case 'channel':
      return router.push(`/channel/${t.channelId}${t.messageId ? `?focus=${t.messageId}` : ''}`);
    case 'thread':
      return router.push(`/thread/${t.threadId}${t.messageId ? `?focus=${t.messageId}` : ''}`);
    case 'reminders':
      return router.push('/reminders');
    case 'path':
      return router.push(t.path as never);
  }
}

function greeting(now = new Date()) {
  const h = now.getHours();
  return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

/** Today: everything waiting for you. Swipe right = Done, left = Snooze; long-press for more. */
export default function Today() {
  const t = useTheme();
  const { state } = useStore();
  const cx = useCommands();
  const { items, snoozed, loaded, ai, reload, done, snooze, restore } = useInbox();
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [refreshing, setRefreshing] = useState(false);
  const [snoozeFor, setSnoozeFor] = useState<InboxItem | null>(null);
  const [customFor, setCustomFor] = useState<InboxItem | null>(null);
  const [menuFor, setMenuFor] = useState<InboxItem | null>(null);
  const [phrase, setPhrase] = useState('');
  const [catchUp, setCatchUp] = useState(false);

  const showSnoozed = filter === 'snoozed';
  const list = useMemo(() => (showSnoozed ? snoozed : items.filter((i) => matchesInboxFilter(i, filter))), [items, snoozed, filter, showSnoozed]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: items.length, snoozed: snoozed.length };
    for (const i of items) c[inboxFilterOf(i)] = (c[inboxFilterOf(i)] ?? 0) + 1;
    return c;
  }, [items, snoozed]);
  const filters = INBOX_FILTERS.filter((f) => f.value === 'all' || f.value === 'snoozed' || (counts[f.value] ?? 0) > 0 || f.value === filter);
  const first = (state.me?.displayName ?? state.user?.displayName ?? '').split(/\s+/)[0];
  const customAt = phrase.trim() ? parseWhen(phrase, new Date(), cx.tz)?.at ?? null : null;

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <TabHeader
        title="Today"
        right={ai.enabled ? <IconButton icon="zap" tone="frame" accessibilityLabel="Catch me up: summarize everything unread" onPress={() => setCatchUp(true)} /> : undefined}
      />
      <View style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border }}>
        <Text style={{ paddingHorizontal: 16, paddingTop: 12, fontSize: 17, fontWeight: '900', color: t.text }}>
          {greeting()}
          {first ? `, ${first}` : ''}.{' '}
          <Text style={{ fontSize: 15, fontWeight: '400', color: t.muted }}>
            {!loaded ? '' : items.length === 0 ? 'Nothing needs you right now.' : `${items.length} ${items.length === 1 ? 'thing is' : 'things are'} waiting.`}
          </Text>
        </Text>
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
        ListHeaderComponent={<OnboardingChecklist /> /* polish: new workspace owners */}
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
          ) : filter !== 'all' ? (
            <Empty icon="check" title="Nothing here" body="Nothing of this kind is waiting for you." />
          ) : (
            <View style={s.caught} accessibilityRole="summary">
              <View style={[s.caughtMark, { backgroundColor: t.chip }]}>
                <Icon name="check" size={26} color={t.success} />
              </View>
              <Text style={{ fontSize: 22, fontWeight: '900', color: t.text }}>All caught up</Text>
              <Text style={{ fontSize: 15, lineHeight: 21, color: t.muted, textAlign: 'center' }}>
                You’ve read your DMs and mentions, and dealt with your reminders. New things will show up here as they come in.
              </Text>
              {snoozed.length ? <Button title={`${snoozed.length} snoozed`} kind="ghost" size="sm" icon="clock" onPress={() => setFilter('snoozed')} /> : null}
            </View>
          )
        }
        ListFooterComponent={
          list.length ? (
            <Text style={{ color: t.faint, fontSize: 12, textAlign: 'center', paddingVertical: 14 }}>Swipe right for Done · left to Snooze</Text>
          ) : undefined
        }
        renderItem={({ item: i }) => {
          const row = <TodayRow item={i} onLongPress={() => setMenuFor(i)} />;
          return showSnoozed ? (
            <SwipeRow onSwipeRight={() => restore([i.key])} right={{ label: 'Unsnooze', icon: 'rotate-ccw' }}>
              {row}
            </SwipeRow>
          ) : (
            <SwipeRow onSwipeRight={() => done([i.key])} onSwipeLeft={() => setSnoozeFor(i)}>
              {row}
            </SwipeRow>
          );
        }}
      />

      <ActionSheet
        visible={!!menuFor}
        onClose={() => setMenuFor(null)}
        title={menuFor ? (menuFor.actorId && menuFor.kind !== 'dm' ? state.members[menuFor.actorId]?.displayName : menuFor.title) : undefined}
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

function TodayRow({ item: i, onLongPress }: { item: InboxItem; onLongPress: () => void }) {
  const t = useTheme();
  const { state } = useStore();
  const wasSwiped = useSwipeGuard();
  const actor = i.actorId ? state.members[i.actorId] : undefined;
  return (
    <Pressable
      onPress={() => !wasSwiped() && openTarget(i.target)}
      onLongPress={() => !wasSwiped() && onLongPress()}
      accessibilityRole="button"
      accessibilityLabel={`${actor && i.kind !== 'dm' ? actor.displayName : i.title}. ${i.subtitle}. ${plainText(i.preview, state.members)}`}
      accessibilityHint="Opens it. Swipe right for Done, left to snooze."
      style={({ pressed }) => [s.row, pressed && { backgroundColor: t.surface }]}
    >
      <View style={{ width: 36, height: 36 }}>
        {actor ? (
          <>
            <Avatar name={actor.displayName} url={actor.avatarUrl} size={36} />
            <View style={[s.kind, { backgroundColor: i.kind === 'mention' ? t.badge : t.accent, borderColor: t.bg }]}>
              <Icon name={KIND_ICON[i.kind] ?? 'inbox'} size={10} color="#FFFFFF" />
            </View>
          </>
        ) : (
          <View style={[s.tile, { backgroundColor: i.kind === 'reminder' ? t.warningBg : t.accentSoft }]}>
            <Icon name={KIND_ICON[i.kind] ?? 'inbox'} size={18} color={t.accentInk} />
          </View>
        )}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={s.line}>
          <Text style={{ flexShrink: 1, fontSize: 15, fontWeight: '900', color: t.text }} numberOfLines={1}>
            {actor && i.kind !== 'dm' ? actor.displayName : i.title}
          </Text>
          {i.returnedFromSnooze ? <Tag label="Back" tone="accent" /> : null}
          <View style={{ flex: 1 }} />
          {i.count > 1 ? <Text style={{ fontSize: 12, fontWeight: '700', color: t.muted }}>{i.count}</Text> : null}
          <Text style={{ fontSize: 12, color: t.muted }}>{i.snoozedUntil ? `Until ${formatWhen(i.snoozedUntil)}` : shortWhen(i.activityAt)}</Text>
        </View>
        <Text style={{ fontSize: 13, color: t.muted }} numberOfLines={1}>
          {i.subtitle}
        </Text>
        <Text style={{ fontSize: 15, lineHeight: 21, color: t.text }} numberOfLines={2}>
          {i.kind === 'reminder' ? i.preview : plainText(i.preview, state.members)}
        </Text>
      </View>
    </Pressable>
  );
}

function Empty({ icon, title, body }: { icon: IconName; title: string; body: string }) {
  const t = useTheme();
  return (
    <View style={s.caught}>
      <View style={[s.caughtMark, { backgroundColor: t.chip }]}>
        <Icon name={icon} size={24} color={t.muted} />
      </View>
      <Text style={{ fontSize: 17, fontWeight: '900', color: t.text }}>{title}</Text>
      <Text style={{ fontSize: 15, lineHeight: 21, color: t.muted, textAlign: 'center' }}>{body}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  filters: { gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  row: { flexDirection: 'row', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  kind: { position: 'absolute', right: -4, bottom: -4, width: 18, height: 18, borderRadius: 9, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  tile: { width: 36, height: 36, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  caught: { alignItems: 'center', gap: 8, paddingHorizontal: 32, paddingVertical: 56 },
  caughtMark: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
});
