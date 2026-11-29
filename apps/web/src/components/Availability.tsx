import { useState } from 'react';
import { DND_PRESETS, formatWhen, isDndActive, type DndSchedule } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useCommands } from '../state/commands';
import { PopMenu } from './PopMenu';
import { Modal } from './Modal';
import { TimePickerModal } from './TimePicker';
import { Toggle } from './Toggle';
import { useNotify } from '../state/notify';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Sidebar control: away/active, pause notifications, notification schedule. */
export function AvailabilityMenu() {
  const { wid, me } = useWorkspace();
  const cx = useCommands();
  const { openPrefs } = useNotify();
  const [dialog, setDialog] = useState<'custom' | 'schedule' | null>(null);
  const dnd = isDndActive(me, cx.now);
  const snoozed = !!me.dndUntil && new Date(me.dndUntil) > cx.now;

  const update = async (b: Parameters<typeof api.updateAvailability>[1], msg: string) => {
    try {
      await api.updateAvailability(wid, b);
      cx.toast(msg);
    } catch (e) {
      cx.toast(errMsg(e));
    }
  };
  const pause = (d: Date) => update({ dndUntil: d.toISOString() }, `🔕 Notifications paused until ${formatWhen(d)}`);

  const items = [
    me.manualAway
      ? { label: 'Set yourself as active', onSelect: () => void update({ manualAway: false }, "You're active") }
      : { label: 'Set yourself as away', onSelect: () => void update({ manualAway: true }, "You're set to away") },
    ...(snoozed ? [{ label: 'Resume notifications', hint: `paused until ${formatWhen(me.dndUntil!)}`, onSelect: () => void update({ dndUntil: null }, 'Notifications resumed') }] : []),
    ...DND_PRESETS.map((p) => ({ label: `Pause for ${p.label.toLowerCase().replace('until ', 'until ')}`.replace('Pause for until', 'Pause until'), onSelect: () => void pause(p.until(new Date(), cx.tz)) })),
    { label: 'Pause until a custom time…', onSelect: () => setDialog('custom') },
    { label: 'Notification schedule…', hint: me.dndSchedule ? 'on' : undefined, onSelect: () => setDialog('schedule') },
    { label: 'Notification preferences…', onSelect: openPrefs },
  ];

  return (
    <>
      <PopMenu
        label={dnd ? '🔕' : me.manualAway ? '◌' : '●'}
        title={`Availability: ${me.manualAway ? 'away' : 'active'}${dnd ? ', notifications paused' : ''}`}
        heading={dnd ? 'Notifications are paused' : me.manualAway ? 'You are away' : 'You are active'}
        className={`icon-btn avail-btn ${me.manualAway ? 'away' : 'active'} ${dnd ? 'dnd' : ''}`}
        align="left"
        items={items}
      />
      {dialog === 'custom' && <TimePickerModal title="Pause notifications until…" confirmLabel="Pause" tz={cx.tz} onPick={pause} onClose={() => setDialog(null)} />}
      {dialog === 'schedule' && <ScheduleModal onClose={() => setDialog(null)} />}
    </>
  );
}

function ScheduleModal({ onClose }: { onClose: () => void }) {
  const { wid, me } = useWorkspace();
  const cx = useCommands();
  const cur = me.dndSchedule;
  const [on, setOn] = useState(!!cur);
  const [days, setDays] = useState<number[]>(cur?.days ?? [1, 2, 3, 4, 5]);
  const [start, setStart] = useState(cur?.start ?? '09:00');
  const [end, setEnd] = useState(cur?.end ?? '18:00');
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setErr(null);
    const schedule: DndSchedule | null = on ? { days, start, end, tz: cx.tz } : null;
    try {
      await api.updateAvailability(wid, { dndSchedule: schedule });
      cx.toast(on ? 'Notification schedule saved' : 'Notification schedule turned off');
      onClose();
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  return (
    <Modal title="Notification schedule" onClose={onClose}>
      <div className="form">
        <div className="setting-row">
          <div>
            <b>Only notify me during these hours</b>
            <div className="hint">Outside them, notifications are paused and others see a “z” on your picture. Times are in {cx.tz.replace(/_/g, ' ')}.</div>
          </div>
          <Toggle on={on} onChange={setOn} label="Use a notification schedule" />
        </div>
        <fieldset className="day-picker" disabled={!on}>
          <legend>Days</legend>
          {DAYS.map((d, i) => (
            <label key={d} className={`day-chip ${days.includes(i) ? 'on' : ''}`}>
              <input type="checkbox" checked={days.includes(i)} onChange={(e) => setDays((l) => (e.target.checked ? [...l, i].sort() : l.filter((x) => x !== i)))} />
              {d}
            </label>
          ))}
        </fieldset>
        <div className="time-range">
          <label>
            From
            <input type="time" value={start} onChange={(e) => setStart(e.target.value)} disabled={!on} />
          </label>
          <label>
            To
            <input type="time" value={end} onChange={(e) => setEnd(e.target.value)} disabled={!on} />
          </label>
        </div>
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions">
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={save}>
            Save
          </button>
        </div>
      </div>
    </Modal>
  );
}
