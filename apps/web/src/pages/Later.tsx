import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  decodeChannelLinks,
  describeRecurrence,
  encodeChannelLinks,
  encodeGroupMentions,
  formatWhen,
  parseWhen,
  SCHEDULE_PRESETS,
  SNOOZE_PRESETS,
  type Channel,
  type Reminder,
  type ScheduledMessage,
  type SearchResult,
} from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { decodeMentions, encodeMentions } from '../lib/mentions';
import { usePeople } from '../state/people';
import { useChannelDirectory } from '../lib/channels';
import { useWorkspace } from '../state/workspace';
import { useCommands } from '../state/commands';
import { Body } from '../components/Body';
import { Empty } from '../components/Empty';
import { Modal } from '../components/Modal';
import { PopMenu } from '../components/PopMenu';
import { TimePickerModal } from '../components/TimePicker';
import { relLabel } from '../lib/time';
import { LaterTabs, PageHead } from './PageHead';
import { Icon } from '../components/ui/Icon';
import { Tabs } from '../components/ui/Tabs';
import { useConfirm } from '../components/ui/Confirm';


/** "#general", "Grace Hopper", "a thread in #general" */
function useWhere() {
  const { channels, channelLabel } = useWorkspace();
  return (channelId: string, parentId?: string | null) => {
    const c: Channel | undefined = channels.find((x) => x.id === channelId);
    const name = c ? (c.kind === 'public' || c.kind === 'private' ? `#${c.name}` : channelLabel(c)) : 'a channel';
    return parentId ? `Thread in ${name}` : name;
  };
}

type Tab = 'drafts' | 'scheduled' | 'sent';

export function DraftsPage() {
  const { drafts, scheduled } = useCommands();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab) || 'drafts';
  const tabs: [Tab, string, number?][] = [
    ['drafts', 'Drafts', drafts.size],
    ['scheduled', 'Scheduled', scheduled.length],
    ['sent', 'Sent'],
  ];
  return (
    <div className="pane page">
      <PageHead title="Drafts & sent" icon="send" />
      <div className="page-sub">
        <Tabs<Tab> label="Drafts and sent messages" value={tab} onChange={(k) => setParams({ tab: k })} items={tabs.map(([id, label, count]) => ({ id, label, count }))} />
      </div>
      <div className="page-body">
        {tab === 'drafts' && <DraftsTab />}
        {tab === 'scheduled' && <ScheduledTab />}
        {tab === 'sent' && <SentTab />}
      </div>
    </div>
  );
}

function DraftsTab() {
  const { wid } = useWorkspace();
  const { drafts, deleteDraft, toast } = useCommands();
  const nav = useNavigate();
  const where = useWhere();
  const list = [...drafts.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  if (!list.length)
    return (
      <Empty icon="edit" title="No drafts">
        Anything you start typing and don't send is saved here — on every device you use.
      </Empty>
    );
  return (
    <ul className="later-list">
      {list.map((d) => (
        <li key={d.id} className="later-item">
          <button className="later-main" onClick={() => nav(`/w/${wid}/c/${d.channelId}${d.parentId ? `?thread=${d.parentId}` : ''}`)}>
            <span className="later-where">{where(d.channelId, d.parentId)}</span>
            <span className="later-body">
              <Body body={d.body} inert />
            </span>
            <span className="muted small">Edited {relLabel(d.updatedAt)}</span>
          </button>
          <div className="later-actions">
            <button
              className="btn sm ghost"
              onClick={() =>
                deleteDraft(d)
                  .then(() => toast('Draft deleted'))
                  .catch((e) => toast(errMsg(e)))
              }
            >
              Delete
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function ScheduledTab() {
  const ask = useConfirm();
  const { wid, memberMap } = useWorkspace();
  const { scheduled, upsertScheduled, removeScheduled, toast, tz } = useCommands();
  const where = useWhere();
  const [editing, setEditing] = useState<ScheduledMessage | null>(null);
  const [custom, setCustom] = useState<ScheduledMessage | null>(null);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast(ok);
    } catch (e) {
      toast(errMsg(e));
    }
  };
  const reschedule = (s: ScheduledMessage, at: Date) =>
    run(async () => upsertScheduled((await api.updateScheduled(wid, s.id, { sendAt: at.toISOString() })).scheduled), `Rescheduled for ${formatWhen(at)}`);

  if (!scheduled.length)
    return (
      <Empty icon="clock" title="Nothing scheduled">
        Use the arrow next to Send to schedule a message for later.
      </Empty>
    );
  const now = new Date();
  return (
    <>
      <ul className="later-list">
        {scheduled.map((s) => (
          <li key={s.id} className={`later-item ${s.status === 'failed' ? 'failed' : ''}`}>
            <div className="later-main static">
              <span className="later-where">
                {where(s.channelId, s.parentId)} ·{' '}
                {s.status === 'failed' ? <span className="error-text">Not sent</span> : s.status === 'sending' ? 'Sending…' : <>Sends {formatWhen(s.sendAt, now)}</>}
              </span>
              <span className="later-body">
                <Body body={s.body} inert />
                {s.attachmentIds.length > 0 && (
                  <span className="muted small">
                    {' '}
                    · {s.attachmentIds.length} {s.attachmentIds.length === 1 ? 'file' : 'files'}
                  </span>
                )}
              </span>
              {s.error && <span className="error-text small">{s.error}</span>}
            </div>
            {s.status !== 'sending' && (
              <div className="later-actions">
                <button className="btn sm" onClick={() => run(async () => upsertScheduled((await api.sendScheduledNow(wid, s.id)).scheduled), 'Sent')}>
                  Send now
                </button>
                <PopMenu
                  label={
                    <>
                      Reschedule <Icon name="chevronDown" size={12} />
                    </>
                  }
                  title="Reschedule"
                  className="btn sm"
                  items={[
                    ...SCHEDULE_PRESETS.map((p) => ({ label: p.label, onSelect: () => void reschedule(s, p.at(new Date(), tz)) })),
                    { label: 'Custom time…', onSelect: () => setCustom(s) },
                  ]}
                />
                <button className="btn sm ghost" onClick={() => setEditing(s)}>
                  Edit
                </button>
                <button
                  className="btn sm ghost danger-text"
                  onClick={async () => (await ask({ title: 'Cancel this scheduled message?', body: 'It won’t be sent. This can’t be undone.', confirmLabel: 'Cancel message', cancelLabel: 'Keep it', danger: true })) && run(async () => (await api.cancelScheduled(wid, s.id), removeScheduled(s.id)), 'Scheduled message canceled')}
                >
                  Cancel
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {custom && (
        <TimePickerModal title="Reschedule message" confirmLabel="Reschedule" tz={tz} initial={new Date(Math.max(Date.parse(custom.sendAt), Date.now() + 3600_000))} onPick={(d) => reschedule(custom, d)} onClose={() => setCustom(null)} />
      )}
      {editing && <EditScheduled s={editing} memberMap={memberMap} onClose={() => setEditing(null)} />}
    </>
  );
}

function EditScheduled({ s, memberMap, onClose }: { s: ScheduledMessage; memberMap: ReturnType<typeof useWorkspace>['memberMap']; onClose: () => void }) {
  const { wid } = useWorkspace();
  const { upsertScheduled, toast } = useCommands();
  const { groups, groupMap } = usePeople();
  const dir = useChannelDirectory();
  const [init] = useState(() => decodeMentions(s.body, memberMap, groupMap));
  const [text, setText] = useState(() => decodeChannelLinks(init.text, dir.nameOf));
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    try {
      upsertScheduled((await api.updateScheduled(wid, s.id, { body: encodeChannelLinks(encodeGroupMentions(encodeMentions(text.trim(), init.picked), groups), dir.channels) })).scheduled);
      toast('Scheduled message updated');
      onClose();
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  return (
    <Modal title="Edit scheduled message" onClose={onClose}>
      <div className="form">
        <label>
          Message
          <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} autoFocus />
        </label>
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions">
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={save} disabled={!text.trim()}>
            Save
          </button>
        </div>
      </div>
    </Modal>
  );
}

function SentTab() {
  const { wid } = useWorkspace();
  const nav = useNavigate();
  const where = useWhere();
  const [items, setItems] = useState<SearchResult[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api
      .listSent(wid)
      .then((r) => setItems(r.items))
      .catch((e) => setErr(errMsg(e)));
  }, [wid]);
  if (err) return <div className="error-box">{err}</div>;
  if (!items) return <p className="muted">Loading…</p>;
  if (!items.length) return <Empty icon="send" title="Nothing sent yet" />;
  return (
    <ul className="later-list">
      {items.map(({ message: m }) => (
        <li key={m.id} className="later-item">
          <button className="later-main" onClick={() => nav(`/w/${wid}/c/${m.channelId}${m.parentId ? `?thread=${m.parentId}` : ''}`)}>
            <span className="later-where">
              {where(m.channelId, m.parentId)} · {relLabel(m.createdAt)}
            </span>
            <span className="later-body">{m.body ? <Body body={m.body} inert /> : <span className="muted">Shared a file</span>}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- reminders

export function RemindersPage() {
  const { wid } = useWorkspace();
  const { reminders, upsertReminder, removeReminder, toast, tz, now } = useCommands();
  const nav = useNavigate();
  const where = useWhere();
  const [text, setText] = useState('');
  const [when, setWhen] = useState('in 1 hour');
  const [err, setErr] = useState<string | null>(null);
  const [custom, setCustom] = useState<Reminder | null>(null);
  const parsed = when.trim() ? parseWhen(when, now, tz) : null;

  const run = async (fn: () => Promise<{ reminder: Reminder }>, ok: string) => {
    try {
      upsertReminder((await fn()).reminder);
      toast(ok);
    } catch (e) {
      toast(errMsg(e));
    }
  };

  async function add(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!text.trim()) return setErr('What should we remind you about?');
    if (!parsed) return setErr('Try “in 20 minutes”, “tomorrow at 9am”, “on Friday” or “every weekday at 9:30am”.');
    try {
      const { reminder } = await api.createReminder(wid, { text: text.trim(), when });
      upsertReminder(reminder);
      setText('');
      toast(`I'll remind you ${reminder.recurrence ? describeRecurrence(reminder.recurrence) : formatWhen(reminder.remindAt)}`);
    } catch (x) {
      setErr(errMsg(x));
    }
  }

  const due = reminders.filter((r) => r.status === 'fired');
  const upcoming = reminders.filter((r) => r.status === 'pending').sort((a, b) => a.remindAt.localeCompare(b.remindAt));
  const done = reminders.filter((r) => r.status === 'completed').sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''));

  const row = (r: Reminder) => (
    <li key={r.id} className={`later-item ${r.status}`}>
      <div className="later-main static">
        <span className="later-where">
          {r.status === 'completed'
            ? `Completed ${relLabel(r.completedAt ?? r.remindAt)}`
            : r.status === 'fired'
              ? `Due ${formatWhen(r.firedAt ?? r.remindAt, now)}`
              : r.recurrence
                ? `Repeats ${describeRecurrence(r.recurrence)} · next ${formatWhen(r.remindAt, now)}`
                : formatWhen(r.remindAt, now)}
        </span>
        <span className="later-body">{r.text}</span>
        {r.messageId && r.channelId && (
          <button className="link small" onClick={() => nav(`/w/${wid}/c/${r.channelId}`)}>
            View conversation in {where(r.channelId)}
          </button>
        )}
      </div>
      <div className="later-actions">
        {r.status !== 'completed' && (
          <button className="btn sm" onClick={() => run(() => api.completeReminder(wid, r.id), 'Marked complete')}>
            <Icon name="check" size={14} /> Complete
          </button>
        )}
        {!r.recurrence && (
          <PopMenu
            label={
              <>
                {r.status === 'pending' ? 'Change time' : 'Snooze'} <Icon name="chevronDown" size={12} />
              </>
            }
            title={r.status === 'pending' ? 'Change time' : 'Snooze'}
            className="btn sm"
            items={[
              ...SNOOZE_PRESETS.map((p) => ({ label: p.label, onSelect: () => void run(() => api.updateReminder(wid, r.id, { remindAt: p.at(new Date(), tz).toISOString() }), `Snoozed until ${formatWhen(p.at(new Date(), tz))}`) })),
              { label: 'Custom…', onSelect: () => setCustom(r) },
            ]}
          />
        )}
        <button
          className="btn sm ghost"
          onClick={async () => {
            try {
              await api.deleteReminder(wid, r.id);
              removeReminder(r.id);
            } catch (e) {
              toast(errMsg(e));
            }
          }}
        >
          Delete
        </button>
      </div>
    </li>
  );

  return (
    <div className="pane page">
      <PageHead title="Later" icon="bookmark" />
      <LaterTabs current="reminders" />
      <div className="page-body">
        <form className="reminder-form" onSubmit={add}>
          <label>
            <span className="sr-only">Remind me to</span>
            <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Remind me to…" maxLength={1000} />
          </label>
          <label>
            <span className="sr-only">When</span>
            <input value={when} onChange={(e) => setWhen(e.target.value)} placeholder="tomorrow at 9am" list="when-suggestions" />
            <datalist id="when-suggestions">
              {['in 20 minutes', 'in 1 hour', 'at 3pm', 'tomorrow at 9am', 'next week', 'on Friday', 'every weekday at 9am'].map((x) => (
                <option key={x} value={x} />
              ))}
            </datalist>
          </label>
          <button className="btn primary">Add</button>
          <span className="hint" aria-live="polite">
            {when.trim() ? (parsed ? `${parsed.recurrence ? describeRecurrence(parsed.recurrence) : formatWhen(parsed.at, now)}` : 'Not sure when that is…') : ''}
          </span>
        </form>
        {err && <div className="error-box">{err}</div>}
        <p className="hint">
          Tip: type <code>/remind me to … in 20 minutes</code> in any conversation, or choose “Remind me about this” in a message's More actions menu.
        </p>
        {reminders.length === 0 && (
          <Empty icon="alarm" title="No reminders">
            Huddlebot will message you when a reminder is due.
          </Empty>
        )}
        {due.length > 0 && (
          <section>
            <h2 className="section-title">Due</h2>
            <ul className="later-list">{due.map(row)}</ul>
          </section>
        )}
        {upcoming.length > 0 && (
          <section>
            <h2 className="section-title">Upcoming</h2>
            <ul className="later-list">{upcoming.map(row)}</ul>
          </section>
        )}
        {done.length > 0 && (
          <section>
            <h2 className="section-title">Completed</h2>
            <ul className="later-list">{done.map(row)}</ul>
          </section>
        )}
      </div>
      {custom && (
        <TimePickerModal
          title="Snooze until…"
          confirmLabel="Snooze"
          tz={tz}
          onPick={(d) => run(() => api.updateReminder(wid, custom.id, { remindAt: d.toISOString() }), `Snoozed until ${formatWhen(d)}`)}
          onClose={() => setCustom(null)}
        />
      )}
    </div>
  );
}
