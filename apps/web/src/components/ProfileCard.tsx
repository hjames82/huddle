import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { canStartDirectMessage } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { usePeople } from '../state/people';
import { Modal } from './Modal';
import { Avatar } from './Avatar';
import { LocalTime } from './LocalTime';
import { Icon } from './ui/Icon';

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

  const active = online.has(m.userId);
  return (
    <Modal title="Profile" onClose={onClose} size="md" className="profile-modal">
      <div className="profile-card">
        <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={120} />
        <div className="profile-card-main">
          <h3>
            {m.displayName}
            {m.pronouns && <span className="pronouns"> ({m.pronouns})</span>}
          </h3>
          {m.title && <div className="profile-title">{m.title}</div>}
          <div className="profile-presence">
            <span className={`dot ${active ? 'on' : ''}`} aria-hidden />
            {active ? 'Active' : 'Away'}
            <span aria-hidden>·</span>
            {ROLE_LABEL[m.role]}
            {m.deactivated && <span className="tag danger">Deactivated</span>}
          </div>
          {(m.statusEmoji || m.statusText) && (
            <div className="profile-status">
              {m.statusEmoji} {m.statusText}
            </div>
          )}
          <div className="profile-actions">
            {canStartDirectMessage(me.role, workspace.settings) && !m.deactivated && (
              <button className="btn primary sm" onClick={message} autoFocus>
                <Icon name="message" size={14} /> {isMe ? 'Open your notes' : 'Message'}
              </button>
            )}
            <button className="btn sm" onClick={copyEmail}>
              <Icon name={copied ? 'check' : 'copy'} size={14} /> {copied ? 'Copied' : 'Copy email'}
            </button>
          </div>
        </div>
      </div>
      <dl className="profile-facts">
        {m.timezone && (
          <>
            <dt>
              <Icon name="clock" size={14} /> Local time
            </dt>
            <dd>
              <LocalTime tz={m.timezone} detail={!isMe} />
            </dd>
          </>
        )}
        {m.email && ( // harden: hidden when the workspace doesn't show you email addresses
          <>
            <dt>
              <Icon name="mail" size={14} /> Email
            </dt>
            <dd>
              <a href={`mailto:${m.email}`}>{m.email}</a>
            </dd>
          </>
        )}
        {m.phone && (
          <>
            <dt>
              <Icon name="phone" size={14} /> Phone
            </dt>
            <dd>
              <a href={`tel:${m.phone.replace(/[^0-9+]/g, '')}`}>{m.phone}</a>
            </dd>
          </>
        )}
        {theirGroups.length > 0 && (
          <>
            <dt>
              <Icon name="at" size={14} /> Groups
            </dt>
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
    </Modal>
  );
}
