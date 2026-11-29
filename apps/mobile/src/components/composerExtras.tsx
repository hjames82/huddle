import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../ui/Text';
import { formatWhen, matchCommands, SCHEDULE_PRESETS, shortDate, splitCommand } from '@huddle/shared';
import { api } from '../api';
import { useStore } from '../store';
import { draftKey, useOptionalCommands } from '../commands';
import { fromEditable, toEditable } from '../mentions';
import { useTheme } from '../theme';
import { ActionSheet } from './ActionSheet';
import { afterSheet, WhenModal } from './CommandBits';

/**
 * Composer add-ons: server-synced drafts, the `/` command menu, running commands and
 * scheduling. Lives outside Composer.tsx to keep that file focused.
 */
export function useComposerExtras(o: { channelId: string; parentId?: string; enabled: boolean; text: string; setText: (v: string) => void }) {
  const cx = useOptionalCommands();
  const { state } = useStore();
  const enabled = o.enabled && !!cx;
  const key = draftKey(o.channelId, o.parentId);
  const loadedKey = useRef<string | null>(null);
  const renderedKey = useRef<string | null>(null);
  const lastSaved = useRef('');
  const pending = useRef<{ key: string; channelId: string; parentId: string | null; body: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const cxRef = useRef(cx);
  cxRef.current = cx;

  const flush = () => {
    const p = pending.current;
    if (!p) return;
    clearTimeout(p.timer);
    pending.current = null;
    cxRef.current?.saveDraft(p.channelId, p.parentId, p.body);
  };

  useEffect(() => {
    if (!enabled) {
      // e.g. while editing a message — reload the draft afterwards.
      loadedKey.current = null;
      renderedKey.current = null;
      return;
    }
    if (!cx.draftsReady || loadedKey.current === key) return;
    if (pending.current && pending.current.key !== key) flush();
    loadedKey.current = key;
    const body = cx.drafts.get(key)?.body ?? '';
    lastSaved.current = body;
    if (renderedKey.current === null && o.text.trim() && !body) return;
    o.setText(toEditable(body, state.members));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, cx?.draftsReady]);

  useEffect(() => {
    if (!enabled || loadedKey.current !== key) return;
    if (renderedKey.current !== key) {
      renderedKey.current = key;
      return;
    }
    const body = fromEditable(o.text, state.members);
    if (body.trim() === lastSaved.current.trim()) {
      if (pending.current?.key === key) {
        clearTimeout(pending.current.timer);
        pending.current = null;
      }
      return;
    }
    if (pending.current) clearTimeout(pending.current.timer);
    const entry = { key, channelId: o.channelId, parentId: o.parentId ?? null, body: body.trim() ? body : '', timer: undefined as unknown as ReturnType<typeof setTimeout> };
    entry.timer = setTimeout(
      () => {
        lastSaved.current = entry.body;
        flush();
      },
      body.trim() ? 800 : 0,
    );
    pending.current = entry;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [o.text, key, enabled]);

  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const items = enabled ? matchCommands(cx.commands, o.text) : [];
  const isCommand = (body: string) => enabled && !!splitCommand(body);
  const runCommand = async (body: string) => {
    const r = await cx!.runCommand(o.channelId, o.parentId ?? null, body);
    return { clear: r.ok, left: !!r.left };
  };
  const schedule = (at: Date, body: string, attachmentIds: string[]) =>
    api.scheduleMessage(state.workspace!.id, { channelId: o.channelId, parentId: o.parentId ?? null, body, attachmentIds, sendAt: at.toISOString() });

  return { enabled, items, isCommand, runCommand, schedule, tz: cx?.tz ?? 'UTC' };
}

export function CommandMenu({ items, onPick }: { items: { name: string; usage: string; description: string }[]; onPick: (name: string) => void }) {
  const t = useTheme();
  if (!items.length) return null;
  return (
    <View style={[s.menu, { backgroundColor: t.card, borderColor: t.border }]} accessibilityRole="menu">
      {items.slice(0, 6).map((c) => (
        <Pressable key={c.name} onPress={() => onPick(c.name)} style={({ pressed }) => [s.row, pressed && { backgroundColor: t.surface }]} accessibilityRole="menuitem">
          <Text style={{ color: t.text, fontWeight: '700', fontFamily: 'monospace' }}>{c.usage}</Text>
          <Text numberOfLines={1} style={{ color: t.muted, fontSize: 12 }}>
            {c.description}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** 🕒 next to send: schedule for later. */
export function ScheduleControl({ tz, disabled, onSchedule }: { tz: string; disabled: boolean; onSchedule: (at: Date) => Promise<void> }) {
  const t = useTheme();
  const [sheet, setSheet] = useState(false);
  const [custom, setCustom] = useState(false);
  const now = new Date();
  return (
    <>
      <Pressable
        onPress={() => setSheet(true)}
        disabled={disabled}
        style={[s.btn, { backgroundColor: t.surface, opacity: disabled ? 0.4 : 1 }]}
        accessibilityLabel="Schedule message"
        accessibilityRole="button"
      >
        <Text style={{ fontSize: 17 }}>🕒</Text>
      </Pressable>
      <ActionSheet
        visible={sheet}
        onClose={() => setSheet(false)}
        title="Schedule message"
        actions={[
          ...SCHEDULE_PRESETS.map((p) => ({ label: `${p.label} (${shortDate(p.at(now, tz))})`, onPress: () => void onSchedule(p.at(new Date(), tz)) })),
          { label: 'Custom time…', onPress: () => afterSheet(() => setCustom(true)) },
        ]}
      />
      <WhenModal visible={custom} title="Schedule message" confirmLabel="Schedule" onPick={onSchedule} onClose={() => setCustom(false)} />
    </>
  );
}

export const scheduledNotice = (at: Date) => `Scheduled for ${formatWhen(at)}`;

const s = StyleSheet.create({
  menu: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, marginBottom: 8, overflow: 'hidden' },
  row: { paddingHorizontal: 12, paddingVertical: 8 },
  btn: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
});
