import { useEffect, useMemo, useState } from 'react';
import {
  POLL_MAX_OPTIONS,
  POLL_MIN_OPTIONS,
  POLL_OPTION_MAX,
  POLL_QUESTION_MAX,
  canClosePoll,
  isPollClosed,
  pollMyVotes,
  pollPercent,
  validatePollInput,
  voteBlocker,
  type Channel,
  type Message,
  type Poll,
  personName,
} from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { useSocketEvent } from '../../state/socket';
import { fullLabel } from '../../lib/time';
import { Modal } from '../Modal';
import { Avatar } from '../Avatar';
import { Icon } from '../ui/Icon';
import { Switch } from '../ui/Field';
import { useToast } from '../ui/Toast';

/** Keep the viewer's own choices when a broadcast (which never carries them) replaces the poll. */
const keepMine = (next: Poll, prev: Poll | null): Poll => (next.myVotes === undefined && prev?.myVotes !== undefined ? { ...next, myVotes: prev.myVotes } : next);

/** Interactive poll card inside a message: vote / unvote, result bars, voters, close. */
export function PollCard({ m }: { m: Message }) {
  const { wid, me, channels, memberMap } = useWorkspace();
  const toast = useToast();
  const [poll, setPoll] = useState<Poll | null>(m.poll ?? null);
  const [busy, setBusy] = useState(false);
  const [showVoters, setShowVoters] = useState<string | null>(null);
  const [, tick] = useState(0);

  useEffect(() => setPoll((p) => (m.poll ? keepMine(m.poll, p) : p)), [m.poll]);
  // Anonymous polls: our own choices only come from a per-viewer request.
  useEffect(() => {
    if (!m.poll?.anonymous) return;
    let live = true;
    api
      .getPoll(wid, m.id)
      .then((r) => live && setPoll(r.poll))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [wid, m.id, m.poll?.anonymous]);
  useSocketEvent('poll.updated', (p) => p.messageId === m.id && setPoll((prev) => keepMine(p.poll, prev)));
  // Re-render when an automatic closing time passes.
  useEffect(() => {
    if (!poll?.closesAt || poll.closedAt) return;
    const ms = new Date(poll.closesAt).getTime() - Date.now();
    if (ms <= 0 || ms > 2 ** 31 - 1) return;
    const id = window.setTimeout(() => tick((x) => x + 1), ms + 50);
    return () => window.clearTimeout(id);
  }, [poll?.closesAt, poll?.closedAt]);

  if (!poll) return null;
  const channel = channels.find((c) => c.id === m.channelId) ?? ({ isMember: false, isArchived: false } as Pick<Channel, 'isMember' | 'isArchived'>);
  const mine = pollMyVotes(poll, me.userId);
  const closed = isPollClosed(poll);
  const blocker = voteBlocker(poll, channel);
  const canClose = canClosePoll(me.role, me.userId, poll);
  const leader = Math.max(0, ...poll.options.map((o) => o.count));

  async function vote(optionId: string) {
    if (blocker || busy) return;
    const next = mine.includes(optionId) ? mine.filter((x) => x !== optionId) : poll!.multiple ? [...mine, optionId] : [optionId];
    setBusy(true);
    try {
      const r = await api.votePoll(wid, m.id, next);
      setPoll(r.poll);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  }
  async function setClosed(v: boolean) {
    try {
      setPoll((await api.closePoll(wid, m.id, v)).poll);
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  }

  return (
    <div className={`poll-card ${closed ? 'closed' : ''}`} role="group" aria-label={`Poll: ${poll.question}`}>
      <div className="poll-head">
        <span className="poll-icon" aria-hidden>
          <Icon name="chart" size={16} />
        </span>
        <div className="grow">
          <div className="poll-question">{poll.question}</div>
          <div className="poll-meta">
            {poll.multiple ? 'Choose any' : 'Choose one'}
            {poll.anonymous && (
              <>
                {' · '}
                <Icon name="eyeOff" size={12} /> Anonymous
              </>
            )}
            {closed ? ' · Closed' : poll.closesAt ? ` · Closes ${fullLabel(poll.closesAt)}` : ''}
          </div>
        </div>
      </div>
      <ul className="poll-options">
        {poll.options.map((o) => {
          const pct = pollPercent(poll, o);
          const chosen = mine.includes(o.id);
          return (
            <li key={o.id}>
              <button
                type="button"
                className={`poll-option ${chosen ? 'chosen' : ''} ${closed && o.count === leader && leader > 0 ? 'leader' : ''}`}
                role={poll.multiple ? 'checkbox' : 'radio'}
                aria-checked={chosen}
                aria-disabled={!!blocker}
                title={blocker ?? (chosen ? 'Remove your vote' : 'Vote')}
                onClick={() => vote(o.id)}
              >
                <span className="poll-bar" style={{ width: `${pct}%` }} aria-hidden />
                <span className={`poll-check ${poll.multiple ? 'square' : ''}`} aria-hidden>
                  {chosen && <Icon name="check" size={12} strokeWidth={3} />}
                </span>
                <span className="poll-text">{o.text}</span>
                <span className="poll-count">
                  {o.count} · {pct}%
                </span>
              </button>
              {!poll.anonymous && (o.voterIds?.length ?? 0) > 0 && (
                <button type="button" className="poll-voters" aria-expanded={showVoters === o.id} onClick={() => setShowVoters((s) => (s === o.id ? null : o.id))}>
                  <span className="avatar-stack">
                    {o.voterIds!.slice(0, 5).map((id) => (
                      <Avatar key={id} id={id} name={personName(id, (x) => memberMap.get(x)?.displayName, '?')} url={memberMap.get(id)?.avatarUrl} size={18} />
                    ))}
                  </span>
                  {showVoters === o.id && <span className="poll-voter-names">{o.voterIds!.map((id) => personName(id, (x) => memberMap.get(x)?.displayName)).join(', ')}</span>}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <div className="poll-foot">
        <span className="muted small">
          {poll.voterCount} {poll.voterCount === 1 ? 'person' : 'people'} voted
          {blocker && !closed ? ` · ${blocker}` : ''}
        </span>
        <div className="grow" />
        {canClose && (
          <button type="button" className="btn ghost sm" onClick={() => setClosed(!closed)}>
            {closed ? 'Reopen poll' : 'Close poll'}
          </button>
        )}
      </div>
    </div>
  );
}

const DURATIONS: { id: string; label: string; ms: number | null }[] = [
  { id: 'none', label: 'No end date', ms: null },
  { id: '1h', label: '1 hour', ms: 3_600_000 },
  { id: '1d', label: '1 day', ms: 86_400_000 },
  { id: '3d', label: '3 days', ms: 3 * 86_400_000 },
  { id: '1w', label: '1 week', ms: 7 * 86_400_000 },
  { id: 'custom', label: 'Pick a date…', ms: null },
];

/** "Create a poll" dialog (composer + menu). */
export function PollDialog({ channelId, parentId, onClose }: { channelId: string; parentId?: string; onClose: () => void }) {
  const { wid } = useWorkspace();
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multiple, setMultiple] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [duration, setDuration] = useState('none');
  const [custom, setCustom] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const closesAt = useMemo(() => {
    if (duration === 'custom') return custom ? new Date(custom).toISOString() : null;
    const d = DURATIONS.find((x) => x.id === duration);
    return d?.ms ? new Date(Date.now() + d.ms).toISOString() : null;
  }, [duration, custom]);
  const input = { question, options: options.filter((o) => o.trim()), multiple, anonymous, closesAt, parentId };
  const problem = validatePollInput(input);

  async function submit() {
    if (problem) return setError(problem);
    setSending(true);
    try {
      await api.createPoll(wid, channelId, input);
      onClose();
    } catch (e) {
      setError(errMsg(e));
      setSending(false);
    }
  }

  return (
    <Modal
      title="Create a poll"
      onClose={onClose}
      size="md"
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={sending || !!problem} onClick={submit}>
            {sending ? 'Posting…' : 'Post poll'}
          </button>
        </>
      }
    >
      <form
        className="poll-form"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="field">
          <span className="field-label">Question</span>
          <input className="input" autoFocus maxLength={POLL_QUESTION_MAX} value={question} onChange={(e) => (setQuestion(e.target.value), setError(null))} placeholder="What should we call the launch?" />
        </label>
        <fieldset className="field">
          <legend className="field-label">Options</legend>
          {options.map((o, i) => (
            <div key={i} className="poll-form-option">
              <input
                className="input"
                aria-label={`Option ${i + 1}`}
                maxLength={POLL_OPTION_MAX}
                value={o}
                placeholder={`Option ${i + 1}`}
                onChange={(e) => (setOptions((l) => l.map((x, j) => (j === i ? e.target.value : x))), setError(null))}
              />
              {options.length > POLL_MIN_OPTIONS && (
                <button type="button" className="icon-btn sm" aria-label={`Remove option ${i + 1}`} onClick={() => setOptions((l) => l.filter((_, j) => j !== i))}>
                  <Icon name="close" size={14} />
                </button>
              )}
            </div>
          ))}
          {options.length < POLL_MAX_OPTIONS && (
            <button type="button" className="btn ghost sm" onClick={() => setOptions((l) => [...l, ''])}>
              <Icon name="plus" size={14} /> Add option
            </button>
          )}
        </fieldset>
        <div className="setting-row">
          <div>
            <b>Allow multiple choices</b>
            <div className="hint">People can pick more than one option.</div>
          </div>
          <Switch on={multiple} onChange={setMultiple} label="Allow multiple choices" />
        </div>
        <div className="setting-row">
          <div>
            <b>Anonymous</b>
            <div className="hint">Nobody — not even you or admins — can see who voted for what.</div>
          </div>
          <Switch on={anonymous} onChange={setAnonymous} label="Anonymous votes" />
        </div>
        <label className="field">
          <span className="field-label">Close automatically</span>
          <span className="select">
            <select value={duration} onChange={(e) => setDuration(e.target.value)}>
              {DURATIONS.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </span>
        </label>
        {duration === 'custom' && (
          <label className="field">
            <span className="field-label">Closes at</span>
            <input className="input" type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} />
          </label>
        )}
        {error && (
          <div className="error-text small" role="alert">
            {error}
          </div>
        )}
        <button type="submit" hidden />
      </form>
    </Modal>
  );
}
