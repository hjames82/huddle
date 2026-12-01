import { useEffect, useRef, useState, type ReactNode } from 'react';
import { formatWhen, REMINDER_PRESETS, shortDate, SNOOZE_PRESETS, type Message } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useOptionalCommands } from '../state/commands';
import { Body } from './Body';
import { PopMenu } from './PopMenu';
import { TimePickerModal } from './TimePicker';
import { Icon } from './ui/Icon';
import { IconButton } from './ui/Button';
import type { MenuEntry } from './ui/Menu';
import { GiphyEphemeral } from './Gif';
import { AppIcon, MessageBlocks } from './apps/Blocks';
import { AskEphemeral } from './mcp/AskAi';

/** Replies to slash commands that only you can see, shown inline at the bottom of the conversation. */
export function EphemeralNotes({ channelId, parentId = null }: { channelId: string; parentId?: string | null }) {
  const cx = useOptionalCommands();
  const ref = useRef<HTMLDivElement>(null);
  const list = cx ? cx.ephemerals.filter((e) => e.channelId === channelId && (e.parentId ?? null) === parentId) : [];
  const newest = list[list.length - 1]?.id;
  // They sit after the last message inside the scrolling list: bring a new one into view.
  useEffect(() => {
    if (newest) ref.current?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }, [newest]);
  if (!cx || !list.length) return null;
  return (
    <div className="ephemerals" aria-live="polite" ref={ref}>
      {list.map((e) => (
        <div key={e.id} className="ephemeral">
          {e.app ? (
            <AppIcon emoji={e.app.iconEmoji} color={e.app.iconColor} size={36} />
          ) : (
            <span className="app-tile big" aria-hidden>
              <Icon name="bot" size={20} strokeWidth={2} />
            </span>
          )}
          <div className="ephemeral-main">
            <div className="ephemeral-head">
              <span className="ephemeral-who">{e.ask ? 'Broken AI' : (e.app?.name ?? 'Brokenbot')}</span>
              <span className="tag">App</span>
              <span className="ephemeral-only">
                <Icon name="eye" size={13} /> Only visible to you
              </span>
            </div>
            <div className="ephemeral-body">{e.ask ? <AskEphemeral e={{ ...e, ask: e.ask }} /> : e.gif ? <GiphyEphemeral e={e} preview={e.gif} /> : e.blocks?.length ? <MessageBlocks blocks={e.blocks} ephemeralId={e.id} /> : <Body body={e.text} />}</div>
          </div>
          <IconButton icon="close" size="sm" label="Dismiss" className="ephemeral-x" onClick={() => cx.dismissEphemeral(e.id)} />
        </div>
      ))}
    </div>
  );
}

/** "Mark complete / Snooze" under Brokenbot's reminder messages. */
export function ReminderActions({ messageId }: { messageId: string }) {
  const cx = useOptionalCommands();
  const { wid } = useWorkspace();
  const [err, setErr] = useState<string | null>(null);
  const r = cx?.reminders.find((x) => x.botMessageId === messageId);
  if (!cx || !r) return null;
  const run = async (fn: () => Promise<{ reminder: import('@huddle/shared').Reminder }>) => {
    setErr(null);
    try {
      cx.upsertReminder((await fn()).reminder);
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  if (r.status === 'completed' || (r.recurrence && r.completedAt && r.firedAt && r.completedAt >= r.firedAt))
    return (
      <div className="reminder-actions muted small">
        <Icon name="checkCircle" size={14} /> Marked complete
      </div>
    );
  if (r.status === 'pending' && !r.recurrence) return <div className="reminder-actions muted small">Snoozed until {formatWhen(r.remindAt)}</div>;
  return (
    <div className="reminder-actions" role="group" aria-label="Reminder actions">
      <button className="btn sm" onClick={() => run(() => api.completeReminder(wid, r.id))}>
        <Icon name="check" size={14} /> Mark complete
      </button>
      {!r.recurrence && (
        <PopMenu
          label={
            <>
              Snooze <Icon name="chevronDown" size={12} />
            </>
          }
          title="Snooze"
          className="btn sm"
          align="left"
          items={SNOOZE_PRESETS.map((p) => ({ label: p.label, onSelect: () => void run(() => api.updateReminder(wid, r.id, { remindAt: p.at(new Date(), cx.tz).toISOString() })) }))}
        />
      )}
      {err && <span className="error-text small">{err}</span>}
    </div>
  );
}

/** "Remind me about this" entries for a message's More menu, plus the custom-time dialog. */
export function useRemindItems(message: Message): { items: MenuEntry[] | null; dialog: ReactNode } {
  const cx = useOptionalCommands();
  const { wid } = useWorkspace();
  const [custom, setCustom] = useState(false);
  if (!cx) return { items: null, dialog: null };
  const create = async (at: Date) => {
    try {
      const { reminder } = await api.createReminder(wid, { messageId: message.id, remindAt: at.toISOString() });
      cx.upsertReminder(reminder);
      cx.toast(`I'll remind you ${formatWhen(reminder.remindAt)}.`);
    } catch (e) {
      cx.toast(errMsg(e));
    }
  };
  const now = new Date();
  return {
    items: [
      ...REMINDER_PRESETS.map((p) => ({ label: p.label, hint: p.label.startsWith('In') ? undefined : shortDate(p.at(now, cx.tz)), onSelect: () => void create(p.at(new Date(), cx.tz)) })),
      { label: 'Custom…', onSelect: () => setCustom(true) },
    ],
    dialog: custom && <TimePickerModal title="Remind me about this" confirmLabel="Set reminder" tz={cx.tz} onPick={create} onClose={() => setCustom(false)} />,
  };
}
