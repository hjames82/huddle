import React, { useCallback, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, View, StyleSheet } from 'react-native';
import { Text } from '../src/ui/Text';
import { router, useFocusEffect } from 'expo-router';
import { formatWhen, SCHEDULE_PRESETS, shortDate, type ScheduledMessage, type SearchResult } from '@huddle/shared';
import { api, errorMessage } from '../src/api';
import { channelLabel, useStore } from '../src/store';
import { useCommands } from '../src/commands';
import { useTheme } from '../src/theme';
import { plainText } from '../src/notifications';
import { relative } from '../src/time';
import { ActionSheet, type SheetAction } from '../src/components/ActionSheet';
import { afterSheet, WhenModal } from '../src/components/CommandBits';
import { Empty, Segmented } from '../src/components/ui';

type Tab = 'drafts' | 'scheduled' | 'sent';

/** Drafts (synced across devices), scheduled messages and recently sent. */
export default function DraftsScreen() {
  const t = useTheme();
  const { state } = useStore();
  const cx = useCommands();
  const wid = state.workspace?.id;
  const [tab, setTab] = useState<Tab>('drafts');
  const [sent, setSent] = useState<SearchResult[] | null>(null);
  const [menu, setMenu] = useState<ScheduledMessage | null>(null);
  const [custom, setCustom] = useState<ScheduledMessage | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const where = (channelId: string, parentId?: string | null) => {
    const c = state.channels.find((x) => x.id === channelId);
    const name = c ? (c.kind === 'dm' || c.kind === 'group_dm' ? channelLabel(c, state.members, state.user?.id) : `#${c.name}`) : 'a channel';
    return parentId ? `Thread in ${name}` : name;
  };
  const open = (channelId: string, parentId?: string | null) => router.push(parentId ? `/thread/${parentId}` : `/channel/${channelId}`);

  const loadSent = useCallback(async () => {
    if (!wid) return;
    setSent((await api.listSent(wid).catch(() => ({ items: [] as SearchResult[] }))).items);
  }, [wid]);
  useFocusEffect(
    useCallback(() => {
      if (tab === 'sent') loadSent();
    }, [tab, loadSent]),
  );

  async function refresh() {
    setRefreshing(true);
    await Promise.all([cx.refreshScheduled(), tab === 'sent' ? loadSent() : null]).catch(() => {});
    setRefreshing(false);
  }

  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      Alert.alert('Error', errorMessage(e));
    }
  };
  const reschedule = (s: ScheduledMessage, at: Date) => run(async () => cx.upsertScheduled((await api.updateScheduled(wid!, s.id, { sendAt: at.toISOString() })).scheduled));

  const sheetActions: SheetAction[] = menu
    ? [
        { label: 'Send now', icon: 'send', onPress: () => void run(async () => cx.upsertScheduled((await api.sendScheduledNow(wid!, menu.id)).scheduled)) },
        ...SCHEDULE_PRESETS.map((p) => ({ label: `Reschedule: ${p.label} (${shortDate(p.at(new Date(), cx.tz))})`, icon: 'clock' as const, onPress: () => void reschedule(menu, p.at(new Date(), cx.tz)) })),
        { label: 'Reschedule: custom time…', icon: 'calendar', onPress: () => afterSheet(() => setCustom(menu)) },
        {
          label: 'Cancel message',
          icon: 'trash-2',
          destructive: true,
          onPress: () => void run(async () => (await api.cancelScheduled(wid!, menu.id), cx.removeScheduled(menu.id))),
        },
      ]
    : [];

  const drafts = [...cx.drafts.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const rowStyle = { paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border } as const;

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={{ padding: 16, paddingBottom: 8 }}>
        <Segmented
          value={tab}
          onChange={(v) => setTab(v)}
          options={[
            { label: `Drafts${drafts.length ? ` (${drafts.length})` : ''}`, value: 'drafts' as Tab },
            { label: `Scheduled${cx.scheduled.length ? ` (${cx.scheduled.length})` : ''}`, value: 'scheduled' as Tab },
            { label: 'Sent', value: 'sent' as Tab },
          ]}
        />
      </View>
      {tab === 'drafts' ? (
        <FlatList
          data={drafts}
          keyExtractor={(d) => d.id}
          ListEmptyComponent={<Empty icon="edit-3" title="No drafts" body="Anything you type and don’t send is saved here, on all your devices." />}
          renderItem={({ item: d }) => (
            <Pressable
              onPress={() => open(d.channelId, d.parentId)}
              onLongPress={() =>
                Alert.alert('Delete draft?', undefined, [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Delete', style: 'destructive', onPress: () => cx.saveDraft(d.channelId, d.parentId, '') },
                ])
              }
              style={({ pressed }) => [rowStyle, pressed && { backgroundColor: t.surface }]}
              accessibilityHint="Long-press to delete"
            >
              <Text style={{ color: t.muted, fontSize: 13, fontWeight: '700' }}>
                {where(d.channelId, d.parentId)} · {relative(d.updatedAt)}
              </Text>
              <Text numberOfLines={3} style={{ fontSize: 15, lineHeight: 21, marginTop: 2 }}>
                {plainText(d.body, state.members)}
              </Text>
            </Pressable>
          )}
        />
      ) : tab === 'scheduled' ? (
        <FlatList
          data={cx.scheduled}
          keyExtractor={(s) => s.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={t.accentInk} />}
          ListEmptyComponent={<Empty icon="clock" title="Nothing scheduled" body="Long-press Send in the composer to schedule a message." />}
          renderItem={({ item: s }) => (
            <Pressable
              onPress={() => s.status !== 'sending' && setMenu(s)}
              style={({ pressed }) => [rowStyle, s.status === 'failed' && { backgroundColor: t.warningBg }, pressed && { backgroundColor: t.surface }]}
              accessibilityHint="Opens options: send now, reschedule or cancel"
            >
              <Text style={{ color: s.status === 'failed' ? t.danger : t.muted, fontSize: 13, fontWeight: '700' }}>
                {where(s.channelId, s.parentId)} · {s.status === 'failed' ? 'Not sent' : s.status === 'sending' ? 'Sending…' : `Sends ${formatWhen(s.sendAt)}`}
              </Text>
              <Text numberOfLines={3} style={{ fontSize: 15, lineHeight: 21, marginTop: 2 }}>
                {plainText(s.body, state.members) || 'Attachment'}
              </Text>
              {s.error ? <Text style={{ color: t.danger, fontSize: 12, marginTop: 2 }}>{s.error}</Text> : null}
            </Pressable>
          )}
        />
      ) : (
        <FlatList
          data={sent ?? []}
          keyExtractor={(i) => i.message.id}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={t.accentInk} />}
          ListEmptyComponent={sent ? <Empty icon="send" title="Nothing sent yet" /> : undefined}
          renderItem={({ item: { message: m } }) => (
            <Pressable onPress={() => open(m.channelId, m.parentId)} style={({ pressed }) => [rowStyle, pressed && { backgroundColor: t.surface }]}>
              <Text style={{ color: t.muted, fontSize: 13, fontWeight: '700' }}>
                {where(m.channelId, m.parentId)} · {relative(m.createdAt)}
              </Text>
              <Text numberOfLines={3} style={{ fontSize: 15, lineHeight: 21, marginTop: 2 }}>
                {plainText(m.body, state.members) || 'Attachment'}
              </Text>
            </Pressable>
          )}
        />
      )}
      <ActionSheet visible={!!menu} onClose={() => setMenu(null)} title={menu ? plainText(menu.body, state.members).slice(0, 80) : undefined} actions={sheetActions} />
      <WhenModal visible={!!custom} title="Reschedule message" confirmLabel="Reschedule" onPick={(d) => (custom ? reschedule(custom, d) : undefined)} onClose={() => setCustom(null)} />
    </View>
  );
}
