import { useState, type FormEvent } from 'react';
import { formatWhen, parseWhen } from '@huddle/shared';
import { Modal } from './Modal';

const pad = (n: number) => String(n).padStart(2, '0');
/** Date → value for <input type="datetime-local"> in the browser's zone. */
export function toLocalInput(d: Date) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Pick a custom date & time (in your own time zone), or type one ("friday at 3pm"). */
export function TimePickerModal({
  title,
  confirmLabel,
  initial,
  tz,
  onPick,
  onClose,
}: {
  title: string;
  confirmLabel: string;
  initial?: Date;
  tz: string;
  onPick: (d: Date) => Promise<void> | void;
  onClose: () => void;
}) {
  const start = initial ?? new Date(Date.now() + 60 * 60_000);
  const [value, setValue] = useState(toLocalInput(start));
  const [phrase, setPhrase] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fromPhrase = phrase.trim() ? parseWhen(phrase, new Date(), tz)?.at ?? null : null;
  const picked = phrase.trim() ? fromPhrase : value ? new Date(value) : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!picked || isNaN(picked.getTime())) return setErr(phrase.trim() ? 'Try something like “tomorrow at 3pm” or “in 2 hours”.' : 'Pick a date and time.');
    if (picked.getTime() <= Date.now()) return setErr('Pick a time in the future.');
    setBusy(true);
    try {
      await onPick(picked);
      onClose();
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={title} onClose={onClose} size="sm">
      <form className="form" onSubmit={submit}>
        <label>
          Date and time
          <input type="datetime-local" value={value} min={toLocalInput(new Date())} onChange={(e) => setValue(e.target.value)} disabled={!!phrase.trim()} />
        </label>
        <label>
          Or type it <span className="hint">(e.g. “friday at 3pm”, “in 2 hours”)</span>
          <input value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder="tomorrow at 9am" />
        </label>
        <p className="hint" aria-live="polite">
          {picked && !isNaN(picked.getTime()) ? `${formatWhen(picked)} (${tz.replace(/_/g, ' ')})` : phrase.trim() ? 'Not sure when that is yet…' : ''}
        </p>
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy}>
            {confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}
