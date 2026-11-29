import { useState } from 'react';
import { CLEAR_AFTER_OPTIONS, clearAfterToDate, formatWhen, localTimeZone, type ClearAfter } from '@huddle/shared';
import { useNavigate } from 'react-router-dom';
import { api, errMsg } from '../lib/api';
import { useAuth } from '../state/auth';
import { useWorkspace } from '../state/workspace';
import { Modal } from './Modal';
import { Avatar } from './Avatar';

const STATUS_PRESETS: [string, string][] = [
  ['📅', 'In a meeting'],
  ['🚌', 'Commuting'],
  ['🤒', 'Out sick'],
  ['🌴', 'On vacation'],
  ['🎧', 'Focusing'],
];

export function ProfileModal({ onClose }: { onClose: () => void }) {
  const { user, setUser, signOut } = useAuth();
  const { wid, me, refreshMembers, refreshWorkspace } = useWorkspace();
  const nav = useNavigate();
  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [title, setTitle] = useState(me.title);
  const [statusEmoji, setStatusEmoji] = useState(me.statusEmoji);
  const [statusText, setStatusText] = useState(me.statusText);
  const [clearAfter, setClearAfter] = useState<ClearAfter | 'keep'>(me.statusExpiresAt ? 'keep' : 'never');
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const notifState = typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;

  async function save() {
    setErr(null);
    setOk(false);
    try {
      if (displayName !== user?.displayName) setUser((await api.updateMe({ displayName })).user);
      await api.updateMyMembership(wid, { title });
      if (statusEmoji !== me.statusEmoji || statusText !== me.statusText || clearAfter !== 'keep') {
        const expiresAt = clearAfter === 'keep' ? (me.statusExpiresAt ?? null) : clearAfterToDate(clearAfter, new Date(), localTimeZone())?.toISOString() ?? null;
        await api.setStatus(wid, { statusEmoji, statusText, expiresAt });
      }
      await Promise.all([refreshMembers(), refreshWorkspace()]);
      setOk(true);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  return (
    <Modal title="Your profile" onClose={onClose}>
      <div className="form">
        <div className="profile-head">
          <Avatar name={displayName || '?'} url={user?.avatarUrl} id={user?.id} size={56} />
          <div>
            <b>{user?.email}</b>
            <div className="muted small">Role in this workspace: {me.role}</div>
          </div>
        </div>
        <label>
          Display name
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={80} />
        </label>
        <label>
          Title <span className="hint">(e.g. "Product designer")</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} />
        </label>
        <label>Status</label>
        <div className="status-row">
          <input className="emoji-input" value={statusEmoji} onChange={(e) => setStatusEmoji(e.target.value)} placeholder="🙂" maxLength={4} aria-label="Status emoji" />
          <input value={statusText} onChange={(e) => setStatusText(e.target.value)} placeholder="What's your status?" maxLength={100} aria-label="Status text" />
        </div>
        {(statusEmoji || statusText) && (
          <label className="status-clear">
            Clear after
            <select value={clearAfter} onChange={(e) => setClearAfter(e.target.value as ClearAfter | 'keep')}>
              {me.statusExpiresAt && <option value="keep">{formatWhen(me.statusExpiresAt)} (current)</option>}
              {CLEAR_AFTER_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="chips">
          {STATUS_PRESETS.map(([e, t]) => (
            <button
              key={t}
              className="chip"
              onClick={() => {
                setStatusEmoji(e);
                setStatusText(t);
              }}
            >
              {e} {t}
            </button>
          ))}
          {(statusEmoji || statusText) && (
            <button
              className="chip"
              onClick={() => {
                setStatusEmoji('');
                setStatusText('');
              }}
            >
              Clear status
            </button>
          )}
        </div>
        <div className="setting-row">
          <div>
            <b>Desktop notifications</b>
            <div className="hint">
              {notifState === 'granted'
                ? 'On — you get notified about mentions and direct messages while this tab is in the background.'
                : notifState === 'denied'
                  ? 'Blocked in your browser settings.'
                  : notifState === 'unsupported'
                    ? 'Not supported by this browser.'
                    : 'Get notified about mentions and DMs.'}
            </div>
          </div>
          {notifState === 'default' && (
            <button className="btn sm" onClick={() => Notification.requestPermission().then(() => setOk(false))}>
              Turn on
            </button>
          )}
        </div>
        {err && <div className="error-box">{err}</div>}
        {ok && <div className="ok-box">Saved</div>}
        <div className="form-actions spread">
          <div>
            <button className="btn ghost" onClick={() => nav('/workspaces')}>
              Switch workspace
            </button>
            <button
              className="btn ghost"
              onClick={() => {
                signOut();
                nav('/');
              }}
            >
              Sign out
            </button>
          </div>
          <button className="btn primary" onClick={save}>
            Save
          </button>
        </div>
      </div>
    </Modal>
  );
}
