import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  canStartDirectMessage,
  formatDateValue,
  isAdmin,
  linkHost,
  profileCompleteness,
  tenureLabel,
  visibleFields,
  workingHoursLine,
  workingHoursSummary,
  type Member,
  type MemberProfile,
} from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useGiphy } from '../state/giphy';
import { Modal } from './Modal';
import { Avatar, avatarColor } from './Avatar';
import { Body } from './Body';
import { useNow } from './LocalTime';
import { Icon } from './ui/Icon';
import { Button } from './ui/Button';
import { MenuPopup, type MenuEntry } from './ui/Menu';
import { useFileKey } from '../lib/useFileKey';

const ROLE_LABEL = { owner: 'Workspace owner', admin: 'Workspace admin', member: 'Member', guest: 'Guest' } as const;

/** Cover strip: uploaded image, chosen colour, or a soft colour derived from the person. */
export function ProfileBanner({ profile, userId, className = '' }: { profile?: MemberProfile | null; userId: string; className?: string }) {
  useFileKey(); // scale
  const src = profile?.bannerUrl ? api.avatarSrc(profile.bannerUrl) : null;
  const color = profile?.bannerColor ?? avatarColor(userId);
  return (
    <div className={`profile-banner ${profile?.bannerColor || src ? '' : 'soft'} ${className}`} style={{ ['--banner' as string]: color }} aria-hidden>
      {src && <img src={src} alt="" />}
    </div>
  );
}

/** "Working hours: 9–6 · 3:42 PM local time · Online", with a dot when they're working now. */
export function WorkingLine({ member, profile, online, compact }: { member: Member; profile?: MemberProfile | null; online: boolean; compact?: boolean }) {
  const now = useNow();
  const w = workingHoursLine(profile?.workingHours, member.timezone, online, now);
  const parts = [w.hours && `${compact ? '' : 'Working hours: '}${w.hours}`, w.localTime && `${w.localTime} local time`, w.presence].filter(Boolean);
  if (!w.hours && !w.localTime) return null;
  return (
    <div className={`working-line ${w.working ? 'working' : ''}`}>
      <span className={`working-dot ${w.working ? 'on' : ''}`} title={w.working ? 'Within working hours' : 'Outside working hours'} aria-hidden />
      <span>{parts.join(' · ')}</span>
      {profile?.workingHours && <span className="sr-only">{w.working ? ' (working now)' : ' (outside working hours)'}</span>}
    </div>
  );
}

/** Small "Complete your profile (3 of 6)" card with direct links to what's missing. Dismissible. */
export function ProfileCompletenessCard({ onAction }: { onAction?: () => void }) {
  const { wid, me } = useWorkspace();
  const { profiles, fields, openEditor, putProfile } = useGiphy();
  const [mine, setMine] = useState<MemberProfile | null>(null);
  useEffect(() => {
    api.getProfile(wid, me.userId).then((r) => setMine(r.profile)).catch(() => {});
  }, [wid, me.userId, profiles]);
  if (!mine || mine.completenessDismissed) return null;
  const c = profileCompleteness(me, mine, fields);
  if (c.done >= c.total) return null;
  const dismiss = () => {
    setMine({ ...mine, completenessDismissed: true });
    api.dismissProfileCompleteness(wid).catch(() => {});
    putProfile({ ...mine, completenessDismissed: true });
  };
  return (
    <section className="completeness" aria-label="Complete your profile">
      <div className="completeness-head">
        <div>
          <b>
            Complete your profile ({c.done} of {c.total})
          </b>
          <div className="muted small">Help people know who you are and when to reach you.</div>
        </div>
        <button type="button" className="icon-btn sm" aria-label="Dismiss" data-tooltip="Dismiss" onClick={dismiss}>
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="completeness-bar" role="progressbar" aria-valuemin={0} aria-valuemax={c.total} aria-valuenow={c.done} aria-label="Profile completeness">
        <span style={{ width: `${(c.done / c.total) * 100}%` }} />
      </div>
      <ul className="completeness-list">
        {c.items
          .filter((i) => !i.done)
          .map((i) => (
            <li key={i.key}>
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  onAction?.();
                  openEditor(me.userId, i.key);
                }}
              >
                <Icon name="plus" size={14} /> {i.label}
              </button>
            </li>
          ))}
      </ul>
    </section>
  );
}

/**
 * Full profile: banner, photo, name, pronouns, title, status, local time + working hours,
 * actions (Message / Copy link / More), About, Contact, Org (manager + reports), custom fields,
 * links, expertise and shared channels.
 */
export function FullProfile({ userId, onClose, onOpen }: { userId: string; onClose: () => void; onOpen: (id: string) => void }) {
  const { wid, workspace, memberMap, online, me } = useWorkspace();
  const { profiles, fields, openEditor } = useGiphy();
  const nav = useNavigate();
  const [detail, setDetail] = useState<MemberProfile | null>(null);
  const [more, setMore] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const moreBtn = useRef<HTMLButtonElement>(null);
  const m = memberMap.get(userId);
  const isMe = userId === me.userId;
  const admin = isAdmin(me.role);
  const cached = profiles.get(userId);
  useEffect(() => {
    setDetail(null);
    api.getProfile(wid, userId).then((r) => setDetail(r.profile)).catch(() => {});
  }, [wid, userId, cached]);
  const p = detail ?? cached ?? null;

  if (!m)
    return (
      <Modal title="Profile" onClose={onClose}>
        <p className="muted">This person is no longer in the workspace.</p>
      </Modal>
    );

  const flash = (t: string) => {
    setNote(t);
    window.setTimeout(() => setNote(null), 1800);
  };
  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      flash(`${what} copied`);
    } catch {
      setErr('Could not copy — your browser blocked clipboard access.');
    }
  }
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
  const profileLink = `${window.location.origin}/w/${wid}/people?profile=${userId}`;
  const manager = p?.managerId ? memberMap.get(p.managerId) : undefined;
  const reports = (p?.reportIds ?? []).map((id) => memberMap.get(id)).filter((x): x is Member => !!x && !x.deactivated);
  const shownFields = visibleFields(fields, me.role).filter((f) => p?.fields[f.id]);
  const tenure = tenureLabel(p?.startDate);
  const summary = workingHoursSummary(p?.workingHours);
  const active = online.has(userId);
  const done = isMe ? profileCompleteness(m, p, fields) : null;

  const moreItems: MenuEntry[] = [
    ...(m.email ? [{ label: 'Copy email address', icon: 'mail' as const, onSelect: () => copy(m.email, 'Email') }] : []), // harden: showEmailTo
    { label: 'Copy member ID', icon: 'copy', onSelect: () => copy(m.userId, 'Member ID') },
    ...(p?.managerId || reports.length ? [{ label: 'View their team in People', icon: 'users' as const, onSelect: () => (onClose(), nav(`/w/${wid}/people?manager=${p?.managerId ?? userId}`)) }] : []),
    ...(isMe ? (['sep', { label: 'Edit profile', icon: 'edit', onSelect: () => openEditor(userId) }] as MenuEntry[]) : []),
    ...(!isMe && admin && !m.deactivated ? (['sep', { label: 'Edit manager, start date & fields', icon: 'edit', onSelect: () => openEditor(userId) }] as MenuEntry[]) : []),
  ];

  const person = (x: Member) => (
    <button key={x.userId} type="button" className="org-person" onClick={() => onOpen(x.userId)}>
      <Avatar name={x.displayName} url={x.avatarUrl} id={x.userId} size={32} online={online.has(x.userId)} />
      <span className="grow">
        <b>{x.displayName}</b>
        {x.title && <span className="muted small block">{x.title}</span>}
      </span>
    </button>
  );

  return (
    <Modal title={`${m.displayName} — profile`} onClose={onClose} size="lg" className="profile-full-modal" bodyClassName="profile-full-body">
      <ProfileBanner profile={p} userId={userId} />
      <div className="profile-full">
        <div className="pf-top">
          <div className="pf-avatar">
            <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={112} />
          </div>
          <div className="pf-actions">
            {canStartDirectMessage(me.role, workspace.settings) && !m.deactivated && (
              <Button variant="primary" size="sm" icon="message" onClick={message} autoFocus>
                {isMe ? 'Message yourself' : 'Message'}
              </Button>
            )}
            {isMe && (
              <Button size="sm" icon="edit" onClick={() => openEditor(userId)}>
                Edit profile
              </Button>
            )}
            <Button size="sm" icon="link" onClick={() => copy(profileLink, 'Profile link')}>
              Copy link
            </Button>
            <button ref={moreBtn} type="button" className="btn sm" aria-label="More" aria-haspopup="menu" aria-expanded={more} onClick={() => setMore((o) => !o)}>
              <Icon name="moreH" size={14} /> More
            </button>
          </div>
        </div>
        <h2 className="pf-name">
          {m.displayName}
          {m.pronouns && <span className="pronouns"> ({m.pronouns})</span>}
          {m.role !== 'member' && <span className="tag">{m.role === 'guest' ? 'Guest' : m.role === 'owner' ? 'Owner' : 'Admin'}</span>}
          {m.deactivated && <span className="tag danger">Deactivated</span>}
        </h2>
        {m.title && <div className="pf-title">{m.title}</div>}
        {(m.statusEmoji || m.statusText) && (
          <div className="pf-status">
            {m.statusEmoji} {m.statusText}
          </div>
        )}
        <WorkingLine member={m} profile={p} online={active} />
        {note && (
          <div className="ok-text small" role="status">
            <Icon name="checkCircle" size={14} /> {note}
          </div>
        )}
        {err && <div className="error-box">{err}</div>}

        {done && done.done < done.total && <ProfileCompletenessCard />}

        {p?.about && (
          <section className="pf-section">
            <h3>About</h3>
            <div className="pf-about">
              <Body body={p.about} />
            </div>
          </section>
        )}

        <section className="pf-section">
          <h3>Contact</h3>
          <dl className="pf-facts">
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
            {summary && (
              <>
                <dt>
                  <Icon name="clock" size={14} /> Working hours
                </dt>
                <dd>
                  {summary}
                  {(p?.workingHours?.tz ?? m.timezone) && <span className="muted"> ({(p?.workingHours?.tz ?? m.timezone)!.replace(/_/g, ' ')})</span>}
                </dd>
              </>
            )}
            {tenure && (
              <>
                <dt>
                  <Icon name="calendar" size={14} /> Start date
                </dt>
                <dd>{tenure}</dd>
              </>
            )}
            <dt>
              <Icon name="shield" size={14} /> Role
            </dt>
            <dd>{ROLE_LABEL[m.role]}</dd>
            {!isMe && p?.sharedChannelCount !== undefined && (
              <>
                <dt>
                  <Icon name="hash" size={14} /> Shared channels
                </dt>
                <dd>{p.sharedChannelCount === 0 ? 'None yet' : `${p.sharedChannelCount} channel${p.sharedChannelCount === 1 ? '' : 's'} in common`}</dd>
              </>
            )}
          </dl>
        </section>

        {(manager || reports.length > 0) && (
          <section className="pf-section">
            <h3>Organization</h3>
            {manager && (
              <div className="org-group">
                <div className="muted small">Reports to</div>
                {person(manager)}
              </div>
            )}
            {reports.length > 0 && (
              <div className="org-group">
                <div className="muted small">
                  {reports.length} direct report{reports.length === 1 ? '' : 's'}
                </div>
                <div className="org-list">{reports.map(person)}</div>
              </div>
            )}
          </section>
        )}

        {shownFields.length > 0 && (
          <section className="pf-section">
            <h3>Details</h3>
            <dl className="pf-facts">
              {shownFields.map((f) => {
                const v = p!.fields[f.id];
                return (
                  <div key={f.id} className="pf-fact">
                    <dt>
                      {f.name}
                      {f.visibility === 'admins' && (
                        <span className="tag" title="Only admins can see this">
                          <Icon name="lock" size={11} /> Admins
                        </span>
                      )}
                    </dt>
                    <dd>
                      {f.type === 'link' ? (
                        <a href={v} target="_blank" rel="noreferrer noopener">
                          {linkHost(v)}
                        </a>
                      ) : f.type === 'date' ? (
                        formatDateValue(v)
                      ) : f.type === 'long_text' ? (
                        <span className="pre-wrap">{v}</span>
                      ) : (
                        v
                      )}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </section>
        )}

        {p && p.links.length > 0 && (
          <section className="pf-section">
            <h3>Links</h3>
            <ul className="pf-links">
              {p.links.map((l) => (
                <li key={l.url}>
                  <a href={l.url} target="_blank" rel="noreferrer noopener">
                    <Icon name="external" size={14} /> {l.label || linkHost(l.url)}
                  </a>
                  <span className="muted small"> {linkHost(l.url)}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {p && p.expertise.length > 0 && (
          <section className="pf-section">
            <h3>Expertise</h3>
            <div className="chips">
              {p.expertise.map((t) => (
                <button key={t} type="button" className="chip" title={`Find people with ${t}`} onClick={() => (onClose(), nav(`/w/${wid}/people?expertise=${encodeURIComponent(t)}`))}>
                  {t}
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
      {more && <MenuPopup anchor={moreBtn} items={moreItems} label="More" align="end" width={260} onClose={() => setMore(false)} />}
    </Modal>
  );
}

/** Opened from people.tsx: keeps a small history so clicking a manager/report swaps the panel. */
export function ProfilePanel({ userId, onClose }: { userId: string; onClose: () => void }) {
  const [id, setId] = useState(userId);
  useEffect(() => setId(userId), [userId]);
  return <FullProfile userId={id} onClose={onClose} onOpen={setId} />;
}
