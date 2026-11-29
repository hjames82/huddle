import { useEffect, useRef, useState, type Dispatch, type KeyboardEvent, type MutableRefObject, type SetStateAction } from 'react';
import { AppIcon } from './apps/Blocks';
import { matchCommands, shortDate, SCHEDULE_PRESETS, splitCommand, type CommandInfo, type MessageMetaInput } from '@huddle/shared';
import { api } from '../lib/api';
import { decodeMentions, encodeMentions } from '../lib/mentions';
import { useWorkspace } from '../state/workspace';
import { draftKey, useOptionalCommands } from '../state/commands';
import { usePeople } from '../state/people';
import { PopMenu } from './PopMenu';
import { TimePickerModal } from './TimePicker';
import { Icon } from './ui/Icon';

interface Opts {
  channelId: string;
  parentId?: string;
  /** Off for the inline "edit message" composer. */
  enabled: boolean;
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  picked: MutableRefObject<Map<string, string>>;
}

/**
 * Composer add-ons: server-side drafts (debounced, follow you across devices), the `/` command
 * menu, running commands, and scheduling. Kept out of Composer.tsx so that file stays small.
 */
export function useComposerExtras({ channelId, parentId, enabled: wanted, text, setText, picked }: Opts) {
  const cx = useOptionalCommands();
  const { wid, memberMap } = useWorkspace();
  const { groupMap } = usePeople();
  const enabled = wanted && !!cx;
  const key = draftKey(channelId, parentId);
  const loadedKey = useRef<string | null>(null);
  const renderedKey = useRef<string | null>(null);
  const lastSaved = useRef('');
  const pending = useRef<{ key: string; channelId: string; parentId: string | null; body: string; timer: number } | null>(null);
  const [sel, setSel] = useState(0);
  const [slashClosed, setSlashClosed] = useState(false);

  const flush = () => {
    const p = pending.current;
    if (!p || !cx) return;
    window.clearTimeout(p.timer);
    pending.current = null;
    cx.saveDraft(p.channelId, p.parentId, p.body);
  };

  // Load the draft for this conversation (after saving whatever was pending for the previous one).
  useEffect(() => {
    if (!enabled || !cx.draftsReady || loadedKey.current === key) return;
    if (pending.current && pending.current.key !== key) flush();
    loadedKey.current = key;
    const body = cx.drafts.get(key)?.body ?? '';
    if (renderedKey.current === null && text.trim()) {
      // Typed before drafts finished loading: keep what's typed, it'll be saved.
      lastSaved.current = body;
      return;
    }
    lastSaved.current = body;
    const d = decodeMentions(body, memberMap, groupMap);
    picked.current = d.picked;
    setText(d.text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, cx?.draftsReady]);

  // Save as you type (debounced); clearing the box deletes the draft right away.
  useEffect(() => {
    if (!enabled || loadedKey.current !== key) return;
    if (renderedKey.current !== key) {
      // First render for this conversation still shows the previous text — skip it.
      renderedKey.current = key;
      return;
    }
    const body = encodeMentions(text, picked.current);
    if (body.trim() === lastSaved.current.trim()) {
      if (pending.current?.key === key) {
        window.clearTimeout(pending.current.timer);
        pending.current = null;
      }
      return;
    }
    if (pending.current) window.clearTimeout(pending.current.timer);
    const entry = { key, channelId, parentId: parentId ?? null, body: body.trim() ? body : '', timer: 0 };
    entry.timer = window.setTimeout(
      () => {
        lastSaved.current = entry.body;
        flush();
      },
      body.trim() ? 800 : 0,
    );
    pending.current = entry;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, key, enabled]);

  // Don't lose a pending save when the composer goes away.
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- slash commands
  const items: CommandInfo[] = enabled && !slashClosed ? matchCommands(cx.commands, text) : [];
  useEffect(() => {
    setSel(0);
    if (!text.startsWith('/')) setSlashClosed(false);
  }, [text]);

  function complete(c: CommandInfo) {
    setText(`/${c.name} `);
    setSlashClosed(true);
  }

  /** Returns true if the key was handled by the command menu. */
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!items.length) return false;
    if (e.key === 'ArrowDown') setSel((s) => (s + 1) % items.length);
    else if (e.key === 'ArrowUp') setSel((s) => (s - 1 + items.length) % items.length);
    else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) complete(items[sel] ?? items[0]);
    else if (e.key === 'Escape') setSlashClosed(true);
    else return false;
    e.preventDefault();
    return true;
  }

  const menu =
    items.length > 0 ? (
      <ul className="mention-menu command-menu" role="listbox" aria-label="Commands">
        {items.map((c, i) => (
          <li
            key={c.name}
            role="option"
            aria-selected={i === sel}
            className={i === sel ? 'sel' : ''}
            onMouseDown={(e) => {
              e.preventDefault();
              complete(c);
            }}
          >
            {c.app && <AppIcon emoji={c.app.iconEmoji} color={c.app.iconColor} size={18} />}
            <span className="cmd-usage">{c.usage}</span>
            <span className="muted">{c.description}</span>
          </li>
        ))}
      </ul>
    ) : null;

  const isCommand = (body: string) => enabled && !!splitCommand(body);

  /** Run a slash command; resolves true when the composer should be cleared. */
  async function runCommand(body: string): Promise<{ clear: boolean; left: boolean }> {
    const r = await cx!.runCommand(channelId, parentId ?? null, body);
    return { clear: r.ok, left: !!r.left };
  }

  async function schedule(at: Date, body: string, attachmentIds: string[], meta?: MessageMetaInput) {
    await api.scheduleMessage(wid, { channelId, parentId: parentId ?? null, body, attachmentIds, sendAt: at.toISOString(), ...meta });
  }

  return { enabled, menu, onKeyDown, isCommand, runCommand, schedule, tz: cx?.tz ?? 'UTC' };
}

/** The ▾ next to Send: send later. */
export function ScheduleButton({ disabled, tz, onSchedule }: { disabled: boolean; tz: string; onSchedule: (at: Date) => Promise<void> }) {
  const [custom, setCustom] = useState(false);
  const now = new Date();
  return (
    <>
      <PopMenu
        label={<Icon name="chevronDown" size={14} strokeWidth={2.6} />}
        title="Schedule for later"
        heading="Schedule message"
        className="send-more"
        up
        disabled={disabled}
        items={[
          ...SCHEDULE_PRESETS.map((p) => ({ label: p.label, hint: shortDate(p.at(now, tz)), onSelect: () => void onSchedule(p.at(new Date(), tz)) })),
          { label: 'Custom time…', onSelect: () => setCustom(true) },
        ]}
      />
      {custom && <TimePickerModal title="Schedule message" confirmLabel="Schedule" tz={tz} onPick={onSchedule} onClose={() => setCustom(false)} />}
    </>
  );
}
