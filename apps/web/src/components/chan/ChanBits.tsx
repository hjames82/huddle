import { useEffect, useState } from 'react';
import {
  canAssignManagers,
  canConvertChannel,
  canManageChannel,
  GUEST_KIND_LABELS,
  guestLabel,
  isClientMember,
  isManagerOf,
  type Channel,
  type EditHistory,
  type GuestKind,
  type Member,
  type Message,
} from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { fullLabel } from '../../lib/time';
import { useWorkspace } from '../../state/workspace';
import { Avatar } from '../Avatar';
import { Body } from '../Body';
import { ConfirmDialog, Modal } from '../Modal';
import { Icon } from '../ui/Icon';
import { Menu, type MenuEntry } from '../ui/Menu';
import { useToast } from '../ui/Toast';
import { ClientTag } from '../clients/ClientBits';

/**
 * chan: channel managers, converting channels, guest types and the edit-history dialog (web).
 */

// ---------------------------------------------------------------- edit history

/** "(edited)" — a button that opens the history when you're allowed to see it. */
export function EditedLabel({ m, canView }: { m: Message; canView: boolean }) {
  const [open, setOpen] = useState(false);
  if (!m.editedAt) return null;
  if (!canView)
    return (
      <span className="edited" title={`Edited ${fullLabel(m.editedAt)}`}>
        {' '}
        (edited)
      </span>
    );
  return (
    <>
      {' '}
      <button type="button" className="edited edited-btn" title={`Edited ${fullLabel(m.editedAt)} — view edit history`} onClick={() => setOpen(true)}>
        (edited)
      </button>
      {open && (
        <div onClick={(e) => e.stopPropagation()}>
          <EditHistoryDialog messageId={m.id} onClose={() => setOpen(false)} />
        </div>
      )}
    </>
  );
}

export function EditHistoryDialog({ messageId, onClose }: { messageId: string; onClose: () => void }) {
  const { wid, memberMap } = useWorkspace();
  const [h, setH] = useState<EditHistory | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.messageHistory(wid, messageId).then(setH, (e) => setErr(errMsg(e)));
  }, [wid, messageId]);
  const author = h ? memberMap.get(h.authorId) : undefined;
  const versions = h ? [...h.versions].reverse() : [];
  return (
    <Modal title="Edit history" subtitle={author ? `Message from ${author.displayName}` : undefined} onClose={onClose} size="md" className="edit-history">
      {err && <div className="error-box">{err}</div>}
      {!h && !err && <p className="muted">Loading…</p>}
      {h && (
        <ol className="edit-versions" aria-label="Versions, newest first">
          {versions.map((v, i) => (
            <li key={`${v.versionAt}-${i}`} className={`edit-version ${i === 0 ? 'current' : ''}`}>
              <div className="edit-version-head">
                <Avatar name={author?.displayName ?? '?'} url={author?.avatarUrl} id={h.authorId} size={20} />
                <b>{i === 0 ? 'Current' : i === versions.length - 1 ? 'Original' : `Edit ${versions.length - 1 - i}`}</b>
                <time className="muted small" dateTime={v.versionAt}>
                  {fullLabel(v.versionAt)}
                </time>
              </div>
              <div className="edit-version-body">{v.body ? <Body body={v.body} /> : <span className="muted">(no text)</span>}</div>
            </li>
          ))}
        </ol>
      )}
      <p className="hint">Earlier versions follow your workspace’s message retention.</p>
    </Modal>
  );
}

// ---------------------------------------------------------------- members tab

/** Tags next to a person in a channel's member list: Channel Manager, guest type, role. */
export function MemberTags({ member, channel }: { member: Member | undefined; channel: Channel }) {
  if (!member) return null;
  const manager = (channel.kind === 'public' || channel.kind === 'private') && isManagerOf(member.userId, channel) && member.role !== 'guest';
  const guest = guestLabel(member);
  return (
    <>
      {manager && <span className="tag accent">Channel Manager</span>}
      {isClientMember(member) ? <ClientTag member={member} /> : guest ? <span className="tag">{guest}</span> : member.role !== 'member' && <span className="tag">{member.role === 'owner' ? 'Owner' : 'Admin'}</span>}
    </>
  );
}

/** Per-person menu in the members tab: make / remove channel manager, remove from channel. */
export function MemberActions({
  channel,
  member,
  userId,
  onChannel,
  onRemoved,
  onError,
}: {
  channel: Channel;
  member: Member | undefined;
  userId: string;
  onChannel: (c: Channel) => void;
  onRemoved: (uid: string) => void;
  onError: (e: string) => void;
}) {
  const { wid, me } = useWorkspace();
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const isChannel = channel.kind === 'public' || channel.kind === 'private';
  if (!isChannel) return null;
  const manager = isManagerOf(userId, channel);
  const assign = canAssignManagers(me.role, me.userId, channel) && !!member && member.role !== 'guest' && !member.deactivated;
  const remove = canManageChannel(me.role, me.userId, channel) && userId !== me.userId && !channel.isDefault;
  if (!assign && !remove) return null;
  const name = member?.displayName ?? 'this person';
  async function setManager(v: boolean) {
    try {
      const r = await api.setChannelManager(wid, channel.id, userId, v);
      onChannel({ ...channel, managerIds: r.channel.managerIds });
      toast(v ? `${name} is now a channel manager` : `${name} is no longer a channel manager`, 'success');
    } catch (e) {
      onError(errMsg(e));
    }
  }
  const items: MenuEntry[] = [
    ...(assign ? [{ label: manager ? 'Remove as channel manager' : 'Make channel manager', icon: 'shield' as const, onSelect: () => void setManager(!manager) }] : []),
    ...(assign && remove ? (['sep'] as MenuEntry[]) : []),
    ...(remove ? [{ label: `Remove from #${channel.name}`, icon: 'logout' as const, danger: true, onSelect: () => setConfirm(true) }] : []),
  ];
  return (
    <>
      <Menu label={`Options for ${name}`} className="icon-btn sm" items={items} align="end">
        <Icon name="moreH" size={16} />
      </Menu>
      {confirm && (
        <ConfirmDialog
          title={`Remove ${name} from #${channel.name}?`}
          confirmLabel="Remove"
          danger
          onClose={() => setConfirm(false)}
          onConfirm={async () => {
            try {
              await api.removeChannelMember(wid, channel.id, userId);
              onRemoved(userId);
            } catch (e) {
              onError(errMsg(e));
            }
          }}
        >
          {channel.kind === 'private' ? 'They’ll need to be added again to see this channel.' : 'They can rejoin any time.'}
        </ConfirmDialog>
      )}
    </>
  );
}

// ---------------------------------------------------------------- convert

/** Settings tab row: change to a private / public channel. */
export function ConvertChannelRow({ channel, onChanged, onError }: { channel: Channel; onChanged: (c: Channel) => void; onError: (e: string | null) => void }) {
  const { wid, me, workspace } = useWorkspace();
  const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const to = channel.kind === 'public' ? 'private' : 'public';
  const allowed = canConvertChannel(me.role, me.userId, channel, to, workspace.settings);
  if (channel.kind !== 'public' && channel.kind !== 'private') return null;
  return (
    <div className="setting-row">
      <div>
        <b>{to === 'private' ? 'Change to a private channel' : 'Change to a public channel'}</b>
        <div className="hint">
          {to === 'private'
            ? 'Only people already in the channel keep access. Its history stays; it disappears from browse and search for everyone else.'
            : 'Anyone in the workspace (not guests) can find, read and join it. Only workspace admins can do this.'}
          {!allowed && (channel.isDefault ? ' Default channels must stay public.' : to === 'public' ? '' : ' Only channel managers and admins can change this.')}
        </div>
      </div>
      <button type="button" className="btn sm" disabled={!allowed} onClick={() => setConfirm(true)}>
        <Icon name={to === 'private' ? 'lock' : 'hash'} size={14} /> Make {to}
      </button>
      {confirm && (
        <ConfirmDialog
          title={`Make #${channel.name} ${to}?`}
          confirmLabel={`Make ${to}`}
          danger={to === 'public'}
          onClose={() => setConfirm(false)}
          onConfirm={async () => {
            onError(null);
            try {
              onChanged((await api.convertChannel(wid, channel.id, to)).channel);
              toast(`#${channel.name} is now ${to}`, 'success');
            } catch (e) {
              onError(errMsg(e));
            }
          }}
        >
          {to === 'private'
            ? 'People who aren’t in the channel lose access right away. You can’t undo this yourself — only an admin can make it public again.'
            : 'Everything ever posted here becomes visible to the whole workspace, including older messages.'}
        </ConfirmDialog>
      )}
    </div>
  );
}

/** Group DM details: turn the conversation into a private channel (same people, same history). */
export function ConvertGroupDm({ channel, onChanged, onError }: { channel: Channel; onChanged: (c: Channel) => void; onError: (e: string | null) => void }) {
  const { wid, me, workspace } = useWorkspace();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  if (channel.kind !== 'group_dm' || !canConvertChannel(me.role, me.userId, channel, 'private', workspace.settings)) return null;
  return (
    <>
      <button type="button" className="btn" onClick={() => setOpen(true)}>
        <Icon name="lock" size={16} /> Convert to a private channel
      </button>
      {open && (
        <Modal title="Convert to a private channel" onClose={() => setOpen(false)} size="sm">
          <form
            className="form"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              onError(null);
              try {
                const r = await api.convertChannel(wid, channel.id, 'private', name);
                onChanged(r.channel);
                toast(`#${r.channel.name} created with everyone from this conversation`, 'success');
                setOpen(false);
              } catch (err) {
                onError(errMsg(err));
                setOpen(false);
              } finally {
                setBusy(false);
              }
            }}
          >
            <p className="hint">Everyone in this conversation becomes a member and keeps the full history. You’ll manage the new channel.</p>
            <label>
              Channel name
              <span className="input-with-icon">
                <Icon name="lock" size={14} />
                <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. launch-team" />
              </span>
            </label>
            <div className="form-actions">
              <button type="button" className="btn ghost" onClick={() => setOpen(false)}>
                Cancel
              </button>
              <button className="btn primary" disabled={!name.trim() || busy}>
                Convert
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

// ---------------------------------------------------------------- guests

/** Invite dialog: which kind of guest. */
export function GuestKindPicker({ value, onChange }: { value: GuestKind; onChange: (v: GuestKind) => void }) {
  return (
    <fieldset className="radio-group">
      <legend>Guest type</legend>
      {(['multi', 'single'] as GuestKind[]).map((k) => (
        <label key={k} className="radio">
          <input type="radio" name="guest-kind" checked={value === k} onChange={() => onChange(k)} />
          <span>
            <b>{GUEST_KIND_LABELS[k]}</b>{' '}
            <span className="hint">{k === 'single' ? 'Exactly one channel. They can message people in it.' : 'Only the channels you pick, now or later.'}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** Admin → Members: a guest's type, editable. */
export function GuestKindCell({ member, onChanged, onError }: { member: Member; onChanged: () => void; onError: (e: string) => void }) {
  const { wid } = useWorkspace();
  if (member.role !== 'guest' || member.deactivated) return null;
  return (
    <select
      className="sm"
      aria-label={`Guest type for ${member.displayName}`}
      value={member.guestKind ?? 'multi'}
      onChange={async (e) => {
        try {
          await api.setGuestKind(wid, member.userId, e.target.value as GuestKind);
          onChanged();
        } catch (err) {
          onError(errMsg(err));
        }
      }}
    >
      <option value="multi">Multi-channel</option>
      <option value="single">Single-channel</option>
    </select>
  );
}
