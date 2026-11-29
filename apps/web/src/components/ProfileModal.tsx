import { useMemo, useRef, useState } from 'react';
import { CLEAR_AFTER_OPTIONS, clearAfterToDate, detectTimeZone, formatWhen, localTimeZone, PRONOUN_PRESETS, type ClearAfter } from '@huddle/shared';
import { useNavigate } from 'react-router-dom';
import { api, errMsg } from '../lib/api';
import { squareAvatar, timeZones } from '../lib/image';
import { LocalTime } from './LocalTime';
import { useAuth } from '../state/auth';
import { useWorkspace } from '../state/workspace';
import { Modal } from './Modal';
import { Avatar } from './Avatar';
import { SecurityModal } from './Security';
import { useNotify } from '../state/notify';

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
  const { openPrefs } = useNotify();
  const [displayName, setDisplayName] = useState(user?.displayName ?? '');
  const [title, setTitle] = useState(me.title);
  const [statusEmoji, setStatusEmoji] = useState(me.statusEmoji);
  const [statusText, setStatusText] = useState(me.statusText);
  const [clearAfter, setClearAfter] = useState<ClearAfter | 'keep'>(me.statusExpiresAt ? 'keep' : 'never');
  const [pronouns, setPronouns] = useState(user?.pronouns ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [timezone, setTimezone] = useState(user?.timezone ?? detectTimeZone() ?? '');
  const [photoBusy, setPhotoBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const zones = useMemo(() => {
    const l = timeZones();
    return timezone && !l.includes(timezone) ? [timezone, ...l] : l;
  }, [timezone]);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const [security, setSecurity] = useState(false);
  const notifState = typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;

  async function save() {
    setErr(null);
    setOk(false);
    try {
      if (displayName !== user?.displayName) setUser((await api.updateMe({ displayName })).user);
      if (pronouns !== (user?.pronouns ?? '') || phone !== (user?.phone ?? '') || (timezone || null) !== (user?.timezone ?? null))
        setUser((await api.updateProfile({ pronouns, phone, timezone: timezone || null })).user);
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

  async function pickPhoto(file: File | undefined) {
    if (!file) return;
    setErr(null);
    setOk(false);
    setPhotoBusy(true);
    try {
      const blob = await squareAvatar(file);
      if (blob.size > 2 * 1024 * 1024) throw new Error('That photo is too large even after resizing (2 MB max)');
      const form = new FormData();
      form.append('file', blob, 'avatar.jpg');
      setUser((await api.uploadAvatar(form)).user);
      await refreshMembers();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setPhotoBusy(false);
    }
  }
  async function removePhoto() {
    setErr(null);
    try {
      setUser((await api.removeAvatar()).user);
      await refreshMembers();
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  return (
    <Modal title="Your profile" onClose={onClose}>
      <div className="form">
        <div className="profile-head">
          <Avatar name={displayName || '?'} url={user?.avatarUrl} id={user?.id} size={72} />
          <div>
            <b>{user?.email}</b>
            <div className="muted small">Role in this workspace: {me.role}</div>
            <div className="photo-actions">
              <button type="button" className="btn sm" onClick={() => fileInput.current?.click()} disabled={photoBusy}>
                {photoBusy ? 'Uploading…' : user?.avatarUrl ? 'Change photo' : 'Upload photo'}
              </button>
              {user?.avatarUrl && (
                <button type="button" className="btn ghost sm" onClick={removePhoto}>
                  Remove
                </button>
              )}
              <input
                ref={fileInput}
                type="file"
                accept="image/png,image/jpeg,image/gif,image/webp"
                hidden
                onChange={(e) => {
                  pickPhoto(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </div>
            <div className="hint">Square-cropped automatically. PNG, JPEG, GIF or WebP.</div>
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
        <div className="two-col">
          <label>
            Pronouns <span className="hint">(optional)</span>
            <input value={pronouns} onChange={(e) => setPronouns(e.target.value)} maxLength={40} list="pronoun-presets" placeholder="e.g. they/them" />
            <datalist id="pronoun-presets">
              {PRONOUN_PRESETS.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
          </label>
          <label>
            Phone <span className="hint">(optional)</span>
            <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} placeholder="+1 555 0100" autoComplete="tel" />
          </label>
        </div>
        <label>
          Time zone <span className="hint">{timezone && <LocalTime tz={timezone} />}</span>
          <span className="tz-row">
            <select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              <option value="">Not set</option>
              {zones.map((z) => (
                <option key={z} value={z}>
                  {z.replace(/_/g, ' ')}
                </option>
              ))}
            </select>
            <button type="button" className="btn sm" onClick={() => setTimezone(detectTimeZone() ?? '')}>
              Use this device's
            </button>
          </span>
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
          <div className="row-gap">
            {notifState === 'default' && (
              <button className="btn sm" onClick={() => Notification.requestPermission().then(() => setOk(false))}>
                Turn on
              </button>
            )}
            <button className="btn sm" onClick={() => (onClose(), openPrefs())}>
              Preferences…
            </button>
          </div>
        </div>
        <div className="setting-row">
          <div>
            <b>Account & security</b>
            <div className="hint">Email, password, two-factor authentication and where you’re signed in.</div>
          </div>
          <button className="btn sm" onClick={() => setSecurity(true)}>
            Manage
          </button>
        </div>
        {security && <SecurityModal onClose={() => setSecurity(false)} />}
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
