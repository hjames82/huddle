/**
 * Actions on mobile: intent tags (FYI / Needs reply / Action needed), assignee progress, read
 * receipts and respectful delivery in the composer, and the quiet-hours first-run notice.
 * The rules all come from @huddle/shared (actions.ts), so web and mobile agree.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { AppState, Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import {
  actionsPolicy,
  canCloseIntent,
  canMarkDone,
  canSeeReceipts,
  defaultIntentTargets,
  deliveryPlan,
  deliveryPrompt,
  deliveryRecipientIds,
  extractMentions,
  formatWhen,
  INTENT_INFO,
  INTENT_KINDS,
  intentProgress,
  localTimeZone,
  parseIntentShortcut,
  progressLabel,
  receiptLabel,
  receiptsAutomatic,
  type Channel,
  type DndSchedule,
  type IntentKind,
  type Message,
  type MessageMetaInput,
  type ReceiptDetail,
  type ReceiptSummary,
} from '@huddle/shared';
import { api, errorMessage } from './api';
import { useStore } from './store';
import { useTheme, type Theme } from './theme';
import { subscribe } from './bus';
import { ActionSheet, Avatar, Button, Icon, SegmentedControl, Sheet, Text, useToast } from './components/ui';

function tone(t: Theme, kind: IntentKind) {
  if (kind === 'action') return { fg: t.danger, bg: t.dark ? '#3D1F22' : '#FDECEC' };
  if (kind === 'reply') return { fg: t.dark ? '#F2C744' : '#9A6700', bg: t.warningBg };
  return { fg: t.accentInk, bg: t.accentSoft };
}

/** Small coloured tag label. */
export function IntentLabel({ kind, closed }: { kind: IntentKind; closed?: boolean }) {
  const t = useTheme();
  const c = tone(t, kind);
  return (
    <View style={[s.label, { backgroundColor: closed ? t.chip : c.bg }]} accessibilityLabel={`${INTENT_INFO[kind].label}${closed ? ', closed' : ''}`}>
      <Icon name={kind === 'action' ? 'flag' : kind === 'reply' ? 'message-circle' : 'info'} size={10} color={closed ? t.faint : c.fg} />
      <Text style={{ fontSize: 11, fontWeight: '900', color: closed ? t.faint : c.fg, textDecorationLine: closed ? 'line-through' : 'none' }}>{INTENT_INFO[kind].label}</Text>
    </View>
  );
}

/** Progress, your Done toggle, due date, Close / Reopen — under a tagged message. */
export function IntentPanel({ m }: { m: Message }) {
  const t = useTheme();
  const { state, actions } = useStore();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const ws = state.workspace!;
  const meId = state.user?.id ?? '';
  const intent = m.intent;
  if (!intent || intent.kind === 'fyi') return null;
  const p = intentProgress(intent);
  const mine = intent.targets.find((x) => x.userId === meId);
  const closed = !!intent.closedAt;
  const canClose = canCloseIntent(ws.role, meId, m);
  if (!intent.targets.length && !intent.dueAt && !canClose) return null;
  const overdue = !!intent.dueAt && !closed && !p.complete && new Date(intent.dueAt) < new Date();
  const name = (id: string) => (id === meId ? 'you' : state.members[id]?.displayName ?? 'someone');
  const c = tone(t, intent.kind);

  async function run(fn: () => Promise<{ message: Message }>) {
    setBusy(true);
    try {
      actions.dispatch({ type: 'message', message: (await fn()).message });
    } catch (e) {
      toast(errorMessage(e), 'alert-circle');
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={[s.panel, { borderColor: t.border, borderLeftColor: closed ? t.borderStrong : c.fg, backgroundColor: t.card }]}>
      <View style={{ flex: 1, minWidth: 160 }}>
        {intent.targets.length ? (
          <Text style={{ fontSize: 13, color: t.muted }} numberOfLines={2}>
            <Text style={{ fontWeight: '900', color: t.text }}>{progressLabel(intent)}</Text>
            {closed ? ' · closed' : p.complete ? ' · all done' : ` · waiting on ${p.outstanding.slice(0, 3).map(name).join(', ')}${p.outstanding.length > 3 ? '…' : ''}`}
          </Text>
        ) : null}
        {intent.dueAt ? (
          <Text style={{ fontSize: 12, color: overdue ? t.danger : t.muted, fontWeight: overdue ? '900' : '400', marginTop: 2 }}>
            {overdue ? 'Overdue · ' : 'Due '}
            {formatWhen(intent.dueAt).replace(/ at .*$/, '')}
          </Text>
        ) : null}
      </View>
      {mine && intent.kind === 'action' ? (
        <Pressable
          disabled={busy || !canMarkDone(meId, intent)}
          onPress={() => run(() => api.markActionDone(ws.id, m.id, !mine.doneAt))}
          accessibilityRole="checkbox"
          accessibilityState={{ checked: !!mine.doneAt, disabled: busy || !canMarkDone(meId, intent) }}
          accessibilityLabel="Done"
          style={[s.done, { borderColor: mine.doneAt ? t.success : t.borderStrong, backgroundColor: mine.doneAt ? (t.dark ? '#16352A' : '#E7F6EF') : 'transparent' }]}
        >
          <Icon name={mine.doneAt ? 'check-square' : 'square'} size={16} color={mine.doneAt ? t.success : t.muted} />
          <Text style={{ fontWeight: '900', fontSize: 14, color: mine.doneAt ? t.success : t.text }}>Done</Text>
        </Pressable>
      ) : null}
      {canClose ? (
        <Pressable onPress={() => run(() => api.closeIntent(ws.id, m.id, !closed))} disabled={busy} accessibilityRole="button" hitSlop={8} style={{ paddingHorizontal: 6, paddingVertical: 6 }}>
          <Text style={{ color: t.link, fontWeight: '700', fontSize: 14 }}>{closed ? 'Reopen' : 'Close'}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------- read receipts

const reported = new Set<string>();
let queue: { wid: string; ids: Set<string> } | null = null;
function reportSeen(wid: string, id: string) {
  if (reported.has(id)) return;
  reported.add(id);
  if (!queue) {
    queue = { wid, ids: new Set() };
    setTimeout(() => {
      const q = queue!;
      queue = null;
      const ids = [...q.ids];
      api.reportSeen(q.wid, ids).catch(() => ids.forEach((x) => reported.delete(x)));
    }, 1200);
  }
  queue.ids.add(id);
}

/**
 * Recipients report "seen" when the message is rendered on screen with the app in the foreground
 * (lists only render rows near the viewport). The sender and admins see "Seen by N of M".
 */
export function ReceiptsLine({ m }: { m: Message }) {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const meId = state.user?.id ?? '';
  const on = !!m.receipts && actionsPolicy(ws.settings).allowReadReceipts;
  const viewer = on && canSeeReceipts(ws.role, meId, m, ws.settings);
  const [sum, setSum] = useState<ReceiptSummary | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!on || m.userId === meId) return;
    if (AppState.currentState === 'active') reportSeen(ws.id, m.id);
    const sub = AppState.addEventListener('change', (st) => st === 'active' && reportSeen(ws.id, m.id));
    return () => sub.remove();
  }, [on, m.id, m.userId, meId, ws.id]);
  useEffect(() => {
    if (!viewer) return;
    let live = true;
    api.receiptSummaries(ws.id, [m.id]).then((r) => live && r.summaries[0] && setSum(r.summaries[0]), () => {});
    const off = subscribe('receipts.updated', (p: { workspaceId: string; summary: ReceiptSummary }) => {
      if (p.workspaceId === ws.id && p.summary.messageId === m.id) setSum(p.summary);
    });
    return () => {
      live = false;
      off();
    };
  }, [viewer, ws.id, m.id]);
  if (!on) return null;
  if (!viewer)
    return (
      <View style={s.receipt}>
        <Icon name="eye" size={12} color={t.faint} />
        <Text style={{ fontSize: 12, color: t.faint }}>Read receipt requested</Text>
      </View>
    );
  if (!sum) return null;
  return (
    <>
      <Pressable onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel={`${receiptLabel(sum)}. Show who`} style={s.receipt} hitSlop={6}>
        <Icon name="eye" size={12} color={t.muted} />
        <Text style={{ fontSize: 12, color: t.muted, fontWeight: '700' }}>{receiptLabel(sum)}</Text>
      </Pressable>
      <ReceiptsSheet visible={open} onClose={() => setOpen(false)} m={m} />
    </>
  );
}

function ReceiptsSheet({ visible, onClose, m }: { visible: boolean; onClose: () => void; m: Message }) {
  const t = useTheme();
  const { state } = useStore();
  const [d, setD] = useState<ReceiptDetail | null>(null);
  const [tab, setTab] = useState<'seen' | 'not'>('seen');
  useEffect(() => {
    if (visible) api.receiptDetail(state.workspace!.id, m.id).then((r) => setD(r.receipts), () => {});
  }, [visible, m.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = d ? (tab === 'seen' ? d.seenBy.map((x) => ({ id: x.userId, at: x.seenAt as string | null })) : d.notSeen.map((id) => ({ id, at: null }))) : [];
  return (
    <Sheet visible={visible} onClose={onClose} title={d ? `Read receipts · ${receiptLabel(d)}` : 'Read receipts'}>
      <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
        <SegmentedControl
          options={[
            { label: `Seen${d ? ` (${d.seen})` : ''}`, value: 'seen' as const },
            { label: `Not yet${d ? ` (${d.total - d.seen})` : ''}`, value: 'not' as const },
          ]}
          value={tab}
          onChange={setTab}
        />
      </View>
      {rows.map((r) => (
        <View key={r.id} style={s.person}>
          <Avatar name={state.members[r.id]?.displayName ?? '?'} url={state.members[r.id]?.avatarUrl} size={28} />
          <Text style={{ flex: 1, fontSize: 15 }}>{state.members[r.id]?.displayName ?? 'Former member'}</Text>
          {r.at ? <Text style={{ color: t.muted, fontSize: 13 }}>{formatWhen(r.at)}</Text> : null}
        </View>
      ))}
      {d && !rows.length ? <Text style={{ color: t.muted, padding: 16 }}>{tab === 'seen' ? 'Nobody has seen it yet.' : 'Everyone has seen it.'}</Text> : null}
      <Text style={{ color: t.faint, fontSize: 12, paddingHorizontal: 16, paddingTop: 8 }}>Only the sender and workspace admins can see this list.</Text>
    </Sheet>
  );
}

// ---------------------------------------------------------------- composer

const DUE_PRESETS: { label: string; days: number | 'fri' }[] = [
  { label: 'Today', days: 0 },
  { label: 'Tomorrow', days: 1 },
  { label: 'Friday', days: 'fri' },
  { label: 'In a week', days: 7 },
];
function dueFor(p: (typeof DUE_PRESETS)[number]): string {
  const d = new Date();
  const add = p.days === 'fri' ? (5 - d.getDay() + 7) % 7 : p.days;
  d.setDate(d.getDate() + add);
  d.setHours(17, 0, 0, 0); // end of the working day, sender's time
  return d.toISOString();
}

export function useComposerActions({ channel, body, enabled }: { channel: Channel; body: string; enabled: boolean }) {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const meId = state.user?.id ?? '';
  const policy = actionsPolicy(ws.settings);
  const [intent, setIntent] = useState<IntentKind | null>(null);
  const [assignees, setAssignees] = useState<string[] | null>(null);
  const [due, setDue] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<boolean | undefined>(undefined);
  const [menu, setMenu] = useState(false);
  const [picking, setPicking] = useState(false);
  const [dueOpen, setDueOpen] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);

  const shortcut = parseIntentShortcut(body);
  const kind = intent ?? shortcut?.intent ?? null;
  const autoReceipts = receiptsAutomatic(ws.role, channel, body, ws.settings);
  const receiptsOn = policy.allowReadReceipts && (receipts ?? autoReceipts);
  const defaults = defaultIntentTargets(meId, extractMentions(body), { kind: channel.kind, memberIds: channel.memberIds });
  const targets = kind === 'action' && assignees ? assignees : kind && kind !== 'fyi' ? defaults : [];

  const plan = useMemo(() => {
    if (!enabled || !body || (body.startsWith('/') && !shortcut)) return null;
    const people = deliveryRecipientIds(meId, channel, body)
      .map((id) => state.members[id])
      .filter((m) => !!m);
    return deliveryPlan(people.map((m) => ({ userId: m.userId, displayName: m.displayName, timezone: m.timezone, dndUntil: m.dndUntil, dndSchedule: m.dndSchedule, isBot: m.isBot, deactivated: m.deactivated })));
  }, [enabled, body, shortcut, meId, channel, state.members]);
  const prompt = plan ? deliveryPrompt(plan, new Date(), localTimeZone()) : null;
  const promptKey = plan ? plan.offline.map((o) => o.userId).join(',') : '';

  function reset() {
    setIntent(null);
    setAssignees(null);
    setDue(null);
    setReceipts(undefined);
    setDismissed(null);
  }
  function finalize(raw: string): { body: string; meta: MessageMetaInput } {
    const sc = parseIntentShortcut(raw);
    const k = intent ?? sc?.intent ?? null;
    const meta: MessageMetaInput = {};
    if (k) meta.intent = k;
    if (k === 'action' && assignees) meta.assigneeIds = assignees;
    if (k === 'action' && due) meta.dueAt = due;
    if (receipts !== undefined && policy.allowReadReceipts) meta.requestReceipts = receipts;
    return { body: sc ? sc.rest : raw, meta };
  }
  const clearTag = () => (setIntent(null), setAssignees(null), setDue(null));
  const names = (ids: string[]) => ids.map((id) => state.members[id]?.displayName ?? 'Someone').join(', ');

  const button = enabled ? (
    <Pressable
      onPress={() => setMenu(true)}
      accessibilityRole="button"
      accessibilityLabel="Tag message"
      style={({ pressed }) => [s.tool, pressed && { backgroundColor: t.chip }]}
    >
      <Icon name="flag" size={19} color={kind || receipts ? t.accentInk : t.muted} />
    </Pressable>
  ) : null;

  const chips =
    enabled && (kind || receiptsOn) ? (
      <View style={s.chips}>
        {kind ? (
          <Pressable onPress={intent ? clearTag : undefined} accessibilityRole="button" accessibilityLabel={`${INTENT_INFO[kind].label}${intent ? '. Remove tag' : ''}`}>
            <IntentLabel kind={kind} />
          </Pressable>
        ) : null}
        {kind === 'action' ? (
          <>
            <Pressable onPress={() => setPicking(true)} style={[s.chip, { backgroundColor: t.chip }]} accessibilityRole="button" accessibilityLabel="Assign people">
              <Icon name="users" size={12} color={t.muted} />
              <Text style={{ fontSize: 12, color: t.text, maxWidth: 160 }} numberOfLines={1}>
                {targets.length ? names(targets) : 'Assign people'}
              </Text>
            </Pressable>
            <Pressable onPress={() => setDueOpen(true)} style={[s.chip, { backgroundColor: t.chip }]} accessibilityRole="button" accessibilityLabel="Due date">
              <Icon name="calendar" size={12} color={t.muted} />
              <Text style={{ fontSize: 12, color: t.text }}>{due ? formatWhen(due).replace(/ at .*$/, '') : 'Due date'}</Text>
            </Pressable>
          </>
        ) : null}
        {kind === 'reply' ? <Text style={{ fontSize: 12, color: t.muted }}>{targets.length ? `Tracks replies from ${names(targets)}` : 'Mention people to track replies'}</Text> : null}
        {receiptsOn ? (
          <Pressable onPress={() => setReceipts(false)} style={[s.chip, { backgroundColor: t.chip }]} accessibilityRole="button" accessibilityLabel="Read receipts on. Turn off">
            <Icon name="eye" size={12} color={t.muted} />
            <Text style={{ fontSize: 12, color: t.text }}>Read receipts</Text>
            <Icon name="x" size={12} color={t.muted} />
          </Pressable>
        ) : null}
      </View>
    ) : null;

  function delivery(onDeliverThen: (at: Date) => void, onSendNow: () => void) {
    if (!prompt || !plan || dismissed === promptKey) return null;
    return (
      <View style={[s.prompt, { backgroundColor: t.accentSoft }]} accessibilityLiveRegion="polite">
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Icon name="moon" size={15} color={t.accentInk} style={{ marginTop: 2 }} />
          <Text style={{ flex: 1, fontSize: 14, lineHeight: 19, color: t.text }}>
            {prompt.text}
            {prompt.detail ? <Text style={{ color: t.muted }}>{` ${prompt.detail}`}</Text> : null}
          </Text>
          <Pressable onPress={() => setDismissed(promptKey)} hitSlop={10} accessibilityRole="button" accessibilityLabel="Hide this suggestion">
            <Icon name="x" size={16} color={t.muted} />
          </Pressable>
        </View>
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 8, justifyContent: 'flex-end' }}>
          {plan.deliverAt ? <Button size="sm" title="Deliver then" onPress={() => onDeliverThen(plan.deliverAt!)} /> : null}
          <Button size="sm" kind="secondary" title="Send now" onPress={onSendNow} />
        </View>
      </View>
    );
  }

  const sheets = enabled ? (
    <>
      <ActionSheet
        visible={menu}
        onClose={() => setMenu(false)}
        title="Tag this message"
        actions={[
          ...INTENT_KINDS.map((k) => ({
            label: `${INTENT_INFO[k].label} — ${INTENT_INFO[k].hint}`,
            icon: (k === 'action' ? 'flag' : k === 'reply' ? 'message-circle' : 'info') as 'flag',
            checked: kind === k,
            onPress: () => (setMenu(false), setIntent(kind === k ? null : k)),
          })),
          ...(kind ? [{ label: 'No tag', icon: 'x' as const, onPress: () => (setMenu(false), clearTag()) }] : []),
          ...(policy.allowReadReceipts
            ? [{ label: `Request read receipts${autoReceipts ? ' (on here)' : ''}`, icon: 'eye' as const, checked: receiptsOn, onPress: () => (setMenu(false), setReceipts(!receiptsOn)) }]
            : []),
        ]}
      />
      <ActionSheet
        visible={dueOpen}
        onClose={() => setDueOpen(false)}
        title="Due date"
        actions={[
          ...DUE_PRESETS.map((p) => ({ label: p.label, icon: 'calendar' as const, onPress: () => (setDueOpen(false), setDue(dueFor(p))) })),
          ...(due ? [{ label: 'No due date', icon: 'x' as const, onPress: () => (setDueOpen(false), setDue(null)) }] : []),
        ]}
      />
      <AssigneeSheet
        visible={picking}
        initial={targets}
        onClose={() => setPicking(false)}
        onSave={(ids) => (setAssignees(ids), setIntent('action'), setPicking(false))}
      />
    </>
  ) : null;

  return { button, chips, sheets, delivery, finalize, reset };
}

function AssigneeSheet({ visible, initial, onClose, onSave }: { visible: boolean; initial: string[]; onClose: () => void; onSave: (ids: string[]) => void }) {
  const t = useTheme();
  const { state } = useStore();
  const [sel, setSel] = useState<string[]>(initial);
  useEffect(() => {
    if (visible) setSel(initial);
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const people = Object.values(state.members)
    .filter((m) => !m.deactivated && !m.isBot)
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Assign people"
      footer={
        <View style={{ paddingHorizontal: 16, paddingTop: 8 }}>
          <Button title={sel.length ? `Assign ${sel.length}` : 'Assign'} onPress={() => onSave(sel)} />
        </View>
      }
    >
      {people.map((m) => {
        const on = sel.includes(m.userId);
        return (
          <Pressable
            key={m.userId}
            onPress={() => setSel((l) => (on ? l.filter((x) => x !== m.userId) : [...l, m.userId]))}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: on }}
            style={({ pressed }) => [s.person, pressed && { backgroundColor: t.surface }]}
          >
            <Avatar name={m.displayName} url={m.avatarUrl} size={28} />
            <Text style={{ flex: 1, fontSize: 15 }}>
              {m.displayName}
              {m.userId === state.user?.id ? ' (you)' : ''}
            </Text>
            <Icon name={on ? 'check-square' : 'square'} size={20} color={on ? t.accentInk : t.faint} />
          </Pressable>
        );
      })}
    </Sheet>
  );
}

// ---------------------------------------------------------------- quiet hours notice

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function describe(s: DndSchedule) {
  const days = s.days.length === 5 && [1, 2, 3, 4, 5].every((d) => s.days.includes(d)) ? 'weekdays' : s.days.map((d) => DAYS[d]).join(', ');
  return `${days}, ${s.start}–${s.end}`;
}

/** First run: one line saying quiet hours were set for you, tap to change. */
export function QuietHoursNotice() {
  const t = useTheme();
  const { state } = useStore();
  const wid = state.workspace?.id;
  const [schedule, setSchedule] = useState<DndSchedule | null>(null);
  useEffect(() => {
    if (wid) api.quietHours(wid).then((r) => setSchedule(r.notice ? r.schedule : null), () => {});
  }, [wid, state.me?.dndSchedule?.tz]);
  if (!schedule || !wid) return null;
  const dismiss = () => {
    setSchedule(null);
    api.dismissQuietHoursNotice(wid).catch(() => {});
  };
  return (
    <Pressable
      onPress={() => (dismiss(), router.push('/availability'))}
      accessibilityRole="button"
      accessibilityHint="Opens your notification schedule"
      style={[s.quiet, { backgroundColor: t.accentSoft }]}
    >
      <Icon name="moon" size={15} color={t.accentInk} style={{ marginTop: 2 }} />
      <Text style={{ flex: 1, fontSize: 14, lineHeight: 19, color: t.text }}>
        Notifications {describe(schedule)}, quiet the rest of the time. <Text style={{ color: t.link, fontWeight: '700' }}>Change</Text>
      </Text>
      <Pressable onPress={dismiss} hitSlop={10} accessibilityRole="button" accessibilityLabel="Dismiss">
        <Icon name="x" size={16} color={t.muted} />
      </Pressable>
    </Pressable>
  );
}

const s = StyleSheet.create({
  label: { flexDirection: 'row', alignItems: 'center', gap: 3, alignSelf: 'flex-start', borderRadius: 9, paddingHorizontal: 6, height: 18 },
  panel: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 6, paddingVertical: 8, paddingHorizontal: 10, borderWidth: 1, borderLeftWidth: 3, borderRadius: 8, maxWidth: 520 },
  done: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 16, paddingHorizontal: 10, height: 32 },
  receipt: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4, alignSelf: 'flex-start' },
  person: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, minHeight: 48 },
  tool: { minWidth: 36, height: 36, borderRadius: 8, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, paddingHorizontal: 4, paddingBottom: 4 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 24, borderRadius: 12, paddingHorizontal: 8 },
  prompt: { borderRadius: 10, padding: 10, marginBottom: 8 },
  quiet: { flexDirection: 'row', gap: 8, borderRadius: 10, padding: 12, marginHorizontal: 16, marginVertical: 8 },
});

/** Open items assigned to me (Home card / You row); refreshes when a tagged message involving me changes. */
export function useAssignedCount(): number | null {
  const { state } = useStore();
  const wid = state.workspace?.id;
  const meId = state.user?.id;
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    if (!wid) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = () => api.assignedToMe(wid).then((r) => setN(r.items.length), () => {});
    const soon = ({ message }: { message: Message }) => {
      if (message.workspaceId !== wid || !message.intent || !(message.userId === meId || message.intent.targets.some((x) => x.userId === meId))) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(load, 400);
    };
    load();
    const a = subscribe('message.created', soon);
    const b = subscribe('message.updated', soon);
    return () => {
      a();
      b();
      if (timer) clearTimeout(timer);
    };
  }, [wid, meId]);
  return n;
}
