import { useState } from 'react';
import { canManageUserGroups, groupHandleProblem, normalizeGroupHandle, type UserGroup } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { usePeople } from '../state/people';
import { Modal } from './Modal';
import { Avatar } from './Avatar';
import { useConfirm } from './ui/Confirm';

/** Create or edit a user group: handle, name, description, members and default channels. */
export function GroupEditor({ group, onClose }: { group?: UserGroup; onClose: () => void }) {
  const { wid, members, channels } = useWorkspace();
  const { refreshGroups } = usePeople();
  const [handle, setHandle] = useState(group?.handle ?? '');
  // While creating, the handle follows the name until someone edits it.
  const [handleTouched, setHandleTouched] = useState(!!group);
  const [name, setName] = useState(group?.name ?? '');
  const [description, setDescription] = useState(group?.description ?? '');
  const [memberIds, setMemberIds] = useState<string[]>(group?.memberIds ?? []);
  const [channelIds, setChannelIds] = useState<string[]>(group?.defaultChannelIds ?? []);
  const [filter, setFilter] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const h = normalizeGroupHandle(handle);
  const problem = handle ? groupHandleProblem(h) : null;
  const rooms = channels.filter((c) => (c.kind === 'public' || c.kind === 'private') && !c.isArchived).sort((a, b) => a.name.localeCompare(b.name));
  const people = members
    .filter((m) => !m.deactivated && (m.displayName.toLowerCase().includes(filter.toLowerCase()) || m.email.includes(filter.toLowerCase())))
    .sort((a, b) => Number(memberIds.includes(b.userId)) - Number(memberIds.includes(a.userId)) || a.displayName.localeCompare(b.displayName));
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  async function save() {
    setErr(null);
    setBusy(true);
    try {
      const body = { handle: h, name: name.trim(), description: description.trim(), memberIds, defaultChannelIds: channelIds };
      if (group) await api.updateGroup(wid, group.id, body);
      else await api.createGroup(wid, body);
      await refreshGroups();
      onClose();
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  }

  return (
    <Modal title={group ? `Edit @${group.handle}` : 'New user group'} onClose={onClose} wide>
      <div className="form">
        <div className="two-col">
          <label>
            Name
            <input value={name} onChange={(e) => {
                setName(e.target.value);
                if (!handleTouched) setHandle(normalizeGroupHandle(e.target.value));
              }} placeholder="e.g. Design team" maxLength={80} autoFocus />
          </label>
          <label>
            Handle
            <input value={handle} onChange={(e) => {
                setHandleTouched(true);
                setHandle(e.target.value);
              }} onBlur={() => setHandle(h)} placeholder="design" maxLength={30} aria-invalid={!!problem} />
            {problem ? <span className="error-text small">{problem}</span> : <span className="hint">People mention it as @{h || 'handle'}</span>}
          </label>
        </div>
        <label>
          Description (optional)
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What does this group do?" maxLength={500} />
        </label>

        <fieldset className="group-fieldset">
          <legend>
            Members <span className="muted">({memberIds.length})</span>
          </legend>
          <input placeholder="Filter people" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter people" />
          <ul className="member-list selectable group-pick">
            {people.map((m) => (
              <li key={m.userId} className={memberIds.includes(m.userId) ? 'sel' : ''}>
                <label>
                  <input type="checkbox" checked={memberIds.includes(m.userId)} onChange={() => setMemberIds((l) => toggle(l, m.userId))} />
                  <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={24} />
                  <span className="grow">{m.displayName}</span>
                  <span className="muted small">{m.title || m.email}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>

        <fieldset className="group-fieldset">
          <legend>Default channels</legend>
          <p className="hint">Members are added to these channels when they join the group. Private channels are listed if you're in them.</p>
          <div className="chips">
            {rooms.map((c) => (
              <label key={c.id} className={`chip check-chip ${channelIds.includes(c.id) ? 'on' : ''}`}>
                <input type="checkbox" checked={channelIds.includes(c.id)} onChange={() => setChannelIds((l) => toggle(l, c.id))} />
                {c.kind === 'private' ? '🔒' : '#'} {c.name}
              </label>
            ))}
          </div>
        </fieldset>

        {err && <div className="error-box">{err}</div>}
        <div className="form-actions">
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" onClick={save} disabled={busy || !name.trim() || !h || !!problem}>
            {group ? 'Save changes' : 'Create group'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Read-only view of a group, with Edit/Delete for people allowed to manage groups. */
export function GroupView({ group, onClose, onEdit }: { group: UserGroup; onClose: () => void; onEdit: () => void }) {
  const ask = useConfirm();
  const { wid, me, workspace, memberMap, online, channels } = useWorkspace();
  const { refreshGroups, openProfile } = usePeople();
  const [err, setErr] = useState<string | null>(null);
  const canManage = canManageUserGroups(me.role, workspace.settings);
  const defaults = group.defaultChannelIds.map((id) => channels.find((c) => c.id === id)).filter(Boolean);

  async function remove() {
    if (!(await ask({ title: `Delete @${group.handle}?`, body: 'Messages that mention it will show it as an unknown group.', confirmLabel: 'Delete group', danger: true }))) return;
    try {
      await api.deleteGroup(wid, group.id);
      await refreshGroups();
      onClose();
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  return (
    <Modal title={`@${group.handle}`} onClose={onClose} wide>
      <h3 className="group-title">{group.name}</h3>
      {group.description && <p>{group.description}</p>}
      {defaults.length > 0 && (
        <p className="muted small">
          Default channels: {defaults.map((c) => `${c!.kind === 'private' ? '🔒' : '#'}${c!.name}`).join(', ')}
        </p>
      )}
      <h4>
        {group.memberIds.length} {group.memberIds.length === 1 ? 'member' : 'members'}
      </h4>
      <ul className="member-list">
        {group.memberIds.map((id) => {
          const m = memberMap.get(id);
          return (
            <li key={id}>
              <button type="button" className="member-btn" onClick={() => openProfile(id)}>
                <Avatar name={m?.displayName ?? '?'} url={m?.avatarUrl} id={id} size={32} online={online.has(id)} />
                <span className="grow">
                  {m?.displayName ?? 'Former member'}
                  <span className="muted small block">{m?.title || m?.email}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {err && <div className="error-box">{err}</div>}
      {canManage && (
        <div className="form-actions spread">
          <button className="btn danger-ghost" onClick={remove}>
            Delete group
          </button>
          <button className="btn primary" onClick={onEdit}>
            Edit group
          </button>
        </div>
      )}
    </Modal>
  );
}
