import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { canStartDirectMessage } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { usePeople } from '../state/people';
import { Modal } from './Modal';
import { Avatar } from './Avatar';
import { LocalTime } from './LocalTime';

const ROLE_LABEL = { owner: 'Workspace owner', admin: 'Workspace admin', member: 'Member', guest: 'Guest' } as const;

/** Full profile: photo, name, pronouns, title, status, role, local time, contact and groups. */
export function ProfileCard({ userId, onClose }: { userId: string; onClose: () => void }) {
  const { wid, workspace, memberMap, online, me } = useWorkspace();
  const { groups } = usePeople();
  const nav = useNavigate();
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const m = memberMap.get(userId);
  const isMe = userId === me.userId;

  if (!m)
    return (
      <Modal title="Profile" onClose={onClose}>
        <p className="muted">This person is no longer in the workspace.</p>
      </Modal>
    );

  const theirGroups = groups.filter((g) => g.memberIds.includes(userId));

  async function message() {
    setErr(null);
    try {
      const r = await api.openDm(wid, [userId]);
      onClose();
      nav(`/w/${wid}/c/${r.channel.id}`);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  async function copyEmail() {
    try {
      await navigator.clipboard.writeText(m!.email);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setErr('Could not copy — your browser blocked clipboard access.');
    }
  }

  return (
    <Modal title={m.displayName} onClose={onClose}>
      <div className="profile-card">
        <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={96} online={online.has(m.userId)} />
        <div className="profile-card-main">
          <h3>
            {m.displayName}
            {m.pronouns && <span className="pronouns"> ({m.pronouns})</span>}
          </h3>
          {m.title && <div>{m.title}</div>}
          <div className="muted small">
            {online.has(m.userId) ? 'Active' : 'Away'} · {ROLE_LABEL[m.role]}
            {m.deactivated && ' · deactivated'}
          </div>
          {(m.statusEmoji || m.statusText) && (
            <div className="profile-status">
              {m.statusEmoji} {m.statusText}
            </div>
          )}
        </div>
      </div>
      <dl className="profile-facts">
        {m.timezone && (
          <>
            <dt>Local time</dt>
            <dd>
              <LocalTime tz={m.timezone} detail={!isMe} />
            </dd>
          </>
        )}
        <dt>Email</dt>
        <dd>
          <a href={`mailto:${m.email}`}>{m.email}</a>
        </dd>
        {m.phone && (
          <>
            <dt>Phone</dt>
            <dd>
              <a href={`tel:${m.phone.replace(/[^0-9+]/g, '')}`}>{m.phone}</a>
            </dd>
          </>
        )}
        {theirGroups.length > 0 && (
          <>
            <dt>Groups</dt>
            <dd className="chips">
              {theirGroups.map((g) => (
                <span key={g.id} className="chip" title={g.name}>
                  @{g.handle}
                </span>
              ))}
            </dd>
          </>
        )}
      </dl>
      {err && <div className="error-box">{err}</div>}
      <div className="form-actions">
        <button className="btn" onClick={copyEmail}>
          {copied ? 'Copied ✓' : 'Copy email'}
        </button>
        {canStartDirectMessage(me.role, workspace.settings) && !m.deactivated && (
          <button className="btn primary" onClick={message} autoFocus>
            {isMe ? 'Open your notes' : 'Message'}
          </button>
        )}
      </div>
    </Modal>
  );
}
