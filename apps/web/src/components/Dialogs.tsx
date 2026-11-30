import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { canCreateChannel, canInvite, canRequestChannel, canRequestInvite, CHANNEL_COLORS, daysFromNow, isAdmin, normalizeChannelName, type Channel, type Role } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { Modal } from './Modal';
import { Avatar } from './Avatar';
import { Icon } from './ui/Icon';
import { EmojiPicker } from './EmojiPicker';
import { GuestExpiryPicker } from './ControlBits';
import { GuestKindPicker } from './chan/ChanBits';
import { useToast } from './ui/Toast';
import { InviteClientHint } from './clients/ClientMenu';
import { useShell } from '../state/shell';

export function NewChannelModal({ onClose }: { onClose: () => void }) {
  const { wid, me, workspace, upsertChannel } = useWorkspace();
  const nav = useNavigate();
  const toast = useToast();
  // control: a kind you can't create directly may still be requested from an admin.
  const reqPublic = canRequestChannel(me.role, 'public', workspace.settings);
  const reqPrivate = canRequestChannel(me.role, 'private', workspace.settings);
  const canPublic = canCreateChannel(me.role, 'public', workspace.settings) || reqPublic;
  const canPrivate = canCreateChannel(me.role, 'private', workspace.settings) || reqPrivate;
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [kind, setKind] = useState<'public' | 'private'>(canPublic ? 'public' : 'private');
  const [iconEmoji, setIconEmoji] = useState<string | null>(null);
  const [iconColor, setIconColor] = useState<string>(CHANNEL_COLORS[0]);
  const [picking, setPicking] = useState(false);
  const emojiBtn = useRef<HTMLButtonElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const normalized = normalizeChannelName(name);
  const asRequest = kind === 'public' ? reqPublic : reqPrivate;

  async function create() {
    setBusy(true);
    setErr(null);
    try {
      if (asRequest) {
        await api.createRequest(wid, { kind: 'channel', details: { name, purpose: description, kind } });
        toast(`Request sent — an admin will review #${normalized}`, 'success');
        onClose();
        return;
      }
      const r = await api.createChannel(wid, { name, kind, description, iconEmoji, iconColor: iconEmoji ? iconColor : null });
      upsertChannel(r.channel);
      onClose();
      nav(`/w/${wid}/c/${r.channel.id}`);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Create a channel" onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          create();
        }}
      >
        <p className="hint">Channels are where conversations about a topic happen — like a project, a team, or #lunch-plans.</p>
        <div className="new-channel-name">
          <button
            ref={emojiBtn}
            type="button"
            className="icon-preview sm"
            style={iconEmoji ? { background: iconColor } : undefined}
            aria-label={iconEmoji ? `Channel icon ${iconEmoji}, change` : 'Choose a channel icon'}
            data-tooltip="Channel icon"
            onClick={() => setPicking((p) => !p)}
          >
            {iconEmoji ?? <Icon name={kind === 'private' ? 'lock' : 'hash'} size={20} strokeWidth={2.2} />}
          </button>
          <label className="grow">
            Name
            <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. project-apollo" maxLength={80} />
            {name && normalized !== name && <span className="hint">Will be created as #{normalized}</span>}
          </label>
        </div>
        {iconEmoji && (
          <div className="swatches" role="radiogroup" aria-label="Icon colour">
            {CHANNEL_COLORS.map((c) => (
              <button key={c} type="button" role="radio" aria-checked={iconColor === c} aria-label={`Colour ${c}`} className="swatch" style={{ background: c }} onClick={() => setIconColor(c)}>
                {iconColor === c && <Icon name="check" size={14} strokeWidth={3} />}
              </button>
            ))}
            <button type="button" className="btn sm ghost" onClick={() => setIconEmoji(null)}>
              Use # instead
            </button>
          </div>
        )}
        {picking && (
          <EmojiPicker
            anchor={emojiBtn}
            align="start"
            title="Channel icon"
            onClose={() => setPicking(false)}
            onPick={(e) => {
              setPicking(false);
              if (!e.startsWith(':')) setIconEmoji(e);
            }}
          />
        )}
        <label>
          Description <span className="hint">(optional)</span>
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What's it for?" />
        </label>
        <fieldset className="radio-group">
          <legend>Who can find it?</legend>
          <label className="radio">
            <input type="radio" checked={kind === 'public'} disabled={!canPublic} onChange={() => setKind('public')} />
            <span>
              <b>Public</b> <span className="hint">Anyone in {workspace.name} can find and join</span>
            </span>
          </label>
          <label className="radio">
            <input type="radio" checked={kind === 'private'} disabled={!canPrivate} onChange={() => setKind('private')} />
            <span>
              <b>Private</b> <span className="hint">Only people you add can see it</span>
            </span>
          </label>
          {(!canPublic || !canPrivate) && <p className="hint">Your admins limited who can create some kinds of channels.</p>}
          {asRequest && <p className="hint-box">An admin approves new {kind} channels here. We’ll send them your request, and Huddlebot lets you know when it’s decided.</p>}
        </fieldset>
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!normalized || busy}>
            {asRequest ? 'Send request' : 'Create'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function NewDmModal({ onClose }: { onClose: () => void }) {
  const { wid, me, members, online, refreshChannels } = useWorkspace();
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const list = members.filter(
    (m) => !m.deactivated && m.userId !== me.userId && (m.displayName.toLowerCase().includes(q.toLowerCase()) || m.email.includes(q.toLowerCase())),
  );
  async function go(ids: string[]) {
    try {
      const r = await api.openDm(wid, ids);
      await refreshChannels();
      onClose();
      nav(`/w/${wid}/c/${r.channel.id}`);
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  return (
    <Modal title="New message" onClose={onClose}>
      <div className="form">
        <input autoFocus placeholder="Find people by name or email" value={q} onChange={(e) => setQ(e.target.value)} />
        <p className="hint">Pick one person, or several for a group conversation (up to 8).</p>
        <ul className="member-list selectable">
          {list.map((m) => (
            <li key={m.userId} className={sel.includes(m.userId) ? 'sel' : ''}>
              <label>
                <input
                  type="checkbox"
                  checked={sel.includes(m.userId)}
                  onChange={(e) => setSel((s) => (e.target.checked ? [...s, m.userId].slice(0, 8) : s.filter((x) => x !== m.userId)))}
                />
                <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={28} online={online.has(m.userId)} />
                <span className="grow">
                  {m.displayName} <span className="muted small">{m.title || m.email}</span>
                </span>
                {m.role === 'guest' && <span className="tag">guest</span>}
              </label>
            </li>
          ))}
          {list.length === 0 && <li className="muted">No matches</li>}
        </ul>
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions">
          <button className="btn ghost" onClick={() => go([me.userId])}>
            Notes to self
          </button>
          <button className="btn primary" disabled={sel.length === 0} onClick={() => go(sel)}>
            Start conversation
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function InviteModal({ onClose, onInvited }: { onClose: () => void; onInvited?: () => void }) {
  const { wid, me, workspace } = useWorkspace();
  const { openDialog } = useShell(); // clients
  const s = workspace.settings;
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [channelIds, setChannelIds] = useState<string[]>([]);
  const [all, setAll] = useState<Channel[]>([]);
  const [link, setLink] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const toast = useToast();
  // control: guest expiry (defaults to the workspace's period) and invite requests.
  const [guestExpiresAt, setGuestExpiresAt] = useState<string | null>(() => (s.guestExpiryDays ? daysFromNow(s.guestExpiryDays) : null));
  const [reason, setReason] = useState('');
  const [guestKind, setGuestKind] = useState<'multi' | 'single'>('multi'); // chan
  const asRequest = !canInvite(me.role, s, role) && canRequestInvite(me.role, s, role);

  useEffect(() => {
    if (role === 'guest' && all.length === 0) {
      (isAdmin(me.role) ? api.request<{ channels: Channel[] }>('GET', `/w/${wid}/admin/channels`) : api.listChannels(wid))
        .then((r) => setAll(r.channels.filter((c) => (c.kind === 'public' || c.kind === 'private') && !c.isArchived)))
        .catch(() => {});
    }
  }, [role, wid, me.role, all.length]);

  const roles: [Role, string][] = (
    [
      ['member', 'Member — full access to public channels'],
      ['guest', 'Guest — only the channels you choose'],
      ['admin', 'Admin — can manage people and settings'],
    ] as [Role, string][]
  ).filter(([r]) => canInvite(me.role, s, r) || canRequestInvite(me.role, s, r));

  async function create(withEmail: boolean) {
    setErr(null);
    setLink(null);
    try {
      if (asRequest) {
        await api.createRequest(wid, {
          kind: 'invite',
          details: { email, role: role as 'member' | 'guest', channelIds: role === 'guest' ? channelIds : [], ...(role === 'guest' ? { guestExpiresAt } : {}) },
          reason,
        });
        toast(`Request sent — an admin will review inviting ${email}`, 'success');
        onClose();
        return;
      }
      const r = await api.createInvite(wid, {
        email: withEmail ? email : undefined,
        role,
        channelIds: role === 'guest' ? channelIds : [],
        ...(role === 'guest' ? { guestExpiresAt, guestKind } : {}),
      });
      setLink(r.url);
      onInvited?.();
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  return (
    <Modal title={`Invite people to ${workspace.name}`} onClose={onClose}>
      <div className="form">
        <label>
          Email {!asRequest && <span className="hint">(optional — leave blank for a shareable link)</span>}
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" />
        </label>
        {s.allowedEmailDomains.length > 0 && <p className="hint">Only emails at {s.allowedEmailDomains.join(', ')} can join.</p>}
        <label>
          Invite as
          <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {roles.map(([r, l]) => (
              <option key={r} value={r}>
                {l}
              </option>
            ))}
          </select>
        </label>
        {role === 'guest' && !asRequest && <InviteClientHint onPick={() => (onClose(), openDialog('client'))} />}
        {role === 'guest' && !asRequest && <GuestKindPicker value={guestKind} onChange={(k) => (setGuestKind(k), k === 'single' && setChannelIds((l) => l.slice(0, 1)))} />}
        {role === 'guest' && (
          <fieldset className="check-group">
            <legend>Guest can access</legend>
            {all.map((c) => (
              <label key={c.id} className="check">
                <input
                  type={guestKind === 'single' && !asRequest ? 'radio' : 'checkbox'}
                  name="guest-channels"
                  checked={channelIds.includes(c.id)}
                  onChange={(e) => setChannelIds((l) => (guestKind === 'single' && !asRequest ? [c.id] : e.target.checked ? [...l, c.id] : l.filter((x) => x !== c.id)))}
                />
                {c.kind === 'private' ? 'Private: ' : '#'}
                {c.name}
              </label>
            ))}
          </fieldset>
        )}
        {role === 'guest' && <GuestExpiryPicker value={guestExpiresAt} onChange={setGuestExpiresAt} label="Guest access ends" />}
        {asRequest && (
          <>
            <p className="hint-box">An admin approves invites here. We’ll send them your request and email the invite once it’s approved.</p>
            <label>
              Why are you inviting them? <span className="hint">(optional)</span>
              <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} placeholder="e.g. Contractor for the launch" />
            </label>
          </>
        )}
        {err && <div className="error-box">{err}</div>}
        {link && (
          <div className="ok-box invite-link">
            <span>{email ? `Invite for ${email} created. Share this link:` : 'Anyone with this link can join for 14 days:'}</span>
            <code>{link}</code>
            <button
              className="btn sm"
              onClick={() => {
                navigator.clipboard?.writeText(link);
                setCopied(true);
              }}
            >
              <Icon name={copied ? 'check' : 'copy'} size={14} /> {copied ? 'Copied' : 'Copy link'}
            </button>
          </div>
        )}
        <div className="form-actions">
          {!asRequest && (
            <button className="btn ghost" onClick={() => create(false)} disabled={role === 'guest' && channelIds.length === 0}>
              Create link
            </button>
          )}
          <button className="btn primary" disabled={!email || (role === 'guest' && channelIds.length === 0)} onClick={() => create(true)}>
            {asRequest ? 'Send request' : 'Invite by email'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
