import { useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { canManageUserGroups, type Member, type UserGroup } from '@huddle/shared';
import { useWorkspace } from '../state/workspace';
import { usePeople } from '../state/people';
import { Avatar } from '../components/Avatar';
import { Empty } from '../components/Empty';
import { GroupEditor, GroupView } from '../components/GroupEditor';
import { LocalTime } from '../components/LocalTime';
import { PageHead } from './Discover';
import { Icon } from '../components/ui/Icon';
import { Tabs } from '../components/ui/Tabs';
import { PeopleDirectory } from './PeopleDirectory';

/** Directory: everyone in the workspace, and its user groups. */
export function DirectoryPage() {
  const { tab = 'people' } = useParams();
  const { wid, me, workspace } = useWorkspace();
  const [creating, setCreating] = useState(false);
  const nav = useNavigate();
  const canManage = canManageUserGroups(me.role, workspace.settings);
  return (
    <div className="pane page">
      <PageHead title="People & groups" icon="users">
        {tab === 'groups' && canManage && (
          <button className="btn primary sm" onClick={() => setCreating(true)}>
            <Icon name="plus" size={14} /> New group
          </button>
        )}
      </PageHead>
      <div className="page-sub">
        <Tabs<'people' | 'groups'>
          label="Directory sections"
          value={tab === 'groups' ? 'groups' : 'people'}
          onChange={(t) => nav(t === 'groups' ? `/w/${wid}/people/groups` : `/w/${wid}/people`)}
          items={[
            { id: 'people', label: 'People', icon: 'user' },
            { id: 'groups', label: 'User groups', icon: 'at' },
          ]}
        />
      </div>
      {tab === 'groups' ? <GroupsList /> : <PeopleDirectory />}
      {creating && <GroupEditor onClose={() => setCreating(false)} />}
    </div>
  );
}

export function PersonTile({ m, online }: { m: Member; online?: boolean }) {
  const { openProfile } = usePeople();
  return (
    <li>
      <button type="button" className="person" onClick={() => openProfile(m.userId)}>
        <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={48} online={online} />
        <span className="grow">
          <b>{m.displayName}</b> {m.pronouns && <span className="muted small">({m.pronouns})</span>}{' '}
          {m.role !== 'member' && <span className="tag">{m.role === 'owner' ? 'Owner' : m.role === 'admin' ? 'Admin' : 'Guest'}</span>}
          <span className="muted small block">{m.title || m.email}</span>
          {(m.statusEmoji || m.statusText) && (
            <span className="small block">
              {m.statusEmoji} {m.statusText}
            </span>
          )}
          {m.timezone && <LocalTime tz={m.timezone} className="muted small block" />}
        </span>
      </button>
    </li>
  );
}

function PeopleList() {
  const { members, online } = useWorkspace();
  const [q, setQ] = useState('');
  const ql = q.toLowerCase();
  const shown = members
    .filter(
      (m) =>
        !m.deactivated &&
        (m.displayName.toLowerCase().includes(ql) || m.email.includes(ql) || m.title.toLowerCase().includes(ql) || (m.pronouns ?? '').includes(ql)),
    )
    .sort((a, b) => Number(online.has(b.userId)) - Number(online.has(a.userId)) || a.displayName.localeCompare(b.displayName));
  return (
    <>
      <div className="search-bar">
        <label className="input-with-icon grow">
          <Icon name="search" size={16} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, title or email" aria-label="Search people" />
        </label>
      </div>
      <div className="page-body">
        <ul className="people-grid">
          {shown.map((m) => (
            <PersonTile key={m.userId} m={m} online={online.has(m.userId)} />
          ))}
        </ul>
        {shown.length === 0 && <Empty icon="user" title="No one matches that search" />}
      </div>
    </>
  );
}

function GroupsList() {
  const { me, workspace } = useWorkspace();
  const { groups } = usePeople();
  const [q, setQ] = useState('');
  const [viewing, setViewing] = useState<UserGroup | null>(null);
  const [editing, setEditing] = useState<UserGroup | null>(null);
  const ql = q.toLowerCase().replace(/^@/, '');
  const shown = groups.filter((g) => g.handle.includes(ql) || g.name.toLowerCase().includes(ql) || g.description.toLowerCase().includes(ql));
  return (
    <>
      <div className="search-bar">
        <label className="input-with-icon grow">
          <Icon name="search" size={16} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search groups" aria-label="Search groups" />
        </label>
      </div>
      <div className="page-body">
        {groups.length === 0 ? (
          <Empty icon="at" title="No user groups yet">
            {canManageUserGroups(me.role, workspace.settings)
              ? 'Create a group like @design so people can notify a whole team with one mention.'
              : 'Groups like @design let you notify a whole team with one mention. Ask an admin to create one.'}
          </Empty>
        ) : (
          <GroupTable groups={shown} onOpen={setViewing} />
        )}
      </div>
      {viewing && (
        <GroupView
          group={groups.find((g) => g.id === viewing.id) ?? viewing}
          onClose={() => setViewing(null)}
          onEdit={() => {
            setEditing(viewing);
            setViewing(null);
          }}
        />
      )}
      {editing && <GroupEditor group={groups.find((g) => g.id === editing.id) ?? editing} onClose={() => setEditing(null)} />}
    </>
  );
}

export function GroupTable({ groups, onOpen }: { groups: UserGroup[]; onOpen: (g: UserGroup) => void }) {
  const { memberMap, me } = useWorkspace();
  return (
    <ul className="group-list">
      {groups.map((g) => (
        <li key={g.id}>
          <button type="button" onClick={() => onOpen(g)}>
            <span className="group-handle">@{g.handle}</span>
            <span className="grow">
              <b>{g.name}</b>
              {g.memberIds.includes(me.userId) && <span className="tag accent">You're in it</span>}
              {g.description && <span className="muted small block">{g.description}</span>}
            </span>
            <span className="avatar-stack" aria-label={`${g.memberIds.length} members`}>
              {g.memberIds.slice(0, 4).map((id) => (
                <Avatar key={id} name={memberMap.get(id)?.displayName ?? '?'} url={memberMap.get(id)?.avatarUrl} id={id} size={24} />
              ))}
              <span className="muted small">{g.memberIds.length}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
