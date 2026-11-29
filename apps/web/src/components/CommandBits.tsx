import { useState } from 'react';
import { formatWhen, REMINDER_PRESETS, shortDate, SNOOZE_PRESETS, type Message } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useOptionalCommands } from '../state/commands';
import { Body } from './Body';
import { PopMenu } from './PopMenu';
import { TimePickerModal } from './TimePicker';

/** Replies to slash commands that only you can see, shown inline at the bottom of the conversation. */
export function EphemeralNotes({ channelId, parentId = null }: { channelId: string; parentId?: string | null }) {
  const cx = useOptionalCommands();
  if (!cx) return null;
  const list = cx.ephemerals.filter((e) => e.channelId === channelId && (e.parentId ?? null) === parentId);
  if (!list.length) return null;
  return (
    <div className="ephemerals" aria-live="polite">
      {list.map((e) => (
        <div key={e.id} className="ephemeral">
          <div className="ephemeral-head">
            <span className="ephemeral-who">Huddlebot</span>
            <span className="muted small">Only visible to you</span>
            <button className="icon-btn sm" onClick={() => cx.dismissEphemeral(e.id)} aria-label="Dismiss" title="Dismiss">
              ✕
            </button>
          </div>
          <div className="ephemeral-body">
            <Body body={e.text} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** "Mark complete / Snooze" under Huddlebot's reminder messages. */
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
    return <div className="reminder-actions muted small">✓ Marked complete</div>;
  if (r.status === 'pending' && !r.recurrence) return <div className="reminder-actions muted small">Snoozed until {formatWhen(r.remindAt)}</div>;
  return (
    <div className="reminder-actions" role="group" aria-label="Reminder actions">
      <button className="btn sm" onClick={() => run(() => api.completeReminder(wid, r.id))}>
        ✓ Mark complete
      </button>
      {!r.recurrence && (
        <PopMenu
          label="Snooze ▾"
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

/** ⏰ in a message's hover toolbar. */
export function RemindMenu({ message }: { message: Message }) {
  const cx = useOptionalCommands();
  const { wid } = useWorkspace();
  const [custom, setCustom] = useState(false);
  if (!cx) return null;
  const create = async (at: Date) => {
    try {
      const { reminder } = await api.createReminder(wid, { messageId: message.id, remindAt: at.toISOString() });
      cx.upsertReminder(reminder);
      cx.toast(`⏰ I'll remind you ${formatWhen(reminder.remindAt)}.`);
    } catch (e) {
      cx.toast(errMsg(e));
    }
  };
  const now = new Date();
  return (
    <>
      <PopMenu
        label="⏰"
        title="Remind me about this"
        heading="Remind me about this"
        items={[
          ...REMINDER_PRESETS.map((p) => ({ label: p.label, hint: p.label.startsWith('In') ? undefined : shortDate(p.at(now, cx.tz)), onSelect: () => void create(p.at(new Date(), cx.tz)) })),
          { label: 'Custom…', onSelect: () => setCustom(true) },
        ]}
      />
      {custom && <TimePickerModal title="Remind me about this" confirmLabel="Set reminder" tz={cx.tz} onPick={create} onClose={() => setCustom(false)} />}
    </>
  );
}
