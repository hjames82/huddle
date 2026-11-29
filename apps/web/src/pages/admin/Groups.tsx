import { useState } from 'react';
import { NavLink } from 'react-router-dom';
import type { UserGroup } from '@huddle/shared';
import { useWorkspace } from '../../state/workspace';
import { usePeople } from '../../state/people';
import { Icon } from '../../components/ui/Icon';
import { Empty } from '../../components/Empty';
import { GroupEditor, GroupView } from '../../components/GroupEditor';
import { GroupTable } from '../Directory';

/** Admin → User groups: create, edit and delete groups like @design. */
export function AdminGroups() {
  const { wid, workspace } = useWorkspace();
  const { groups } = usePeople();
  const [creating, setCreating] = useState(false);
  const [viewing, setViewing] = useState<UserGroup | null>(null);
  const [editing, setEditing] = useState<UserGroup | null>(null);
  const who = workspace.settings.whoCanManageUserGroups === 'everyone' ? 'everyone except guests' : 'admins only';
  return (
    <>
      <div className="toolbar">
        <p className="muted grow">
          Mentioning a group notifies everyone in it. Right now {who} can manage groups — change this in{' '}
          <NavLink to={`/w/${wid}/admin/policies`}>Policies</NavLink>.
        </p>
        <button className="btn primary" onClick={() => setCreating(true)}>
          <Icon name="plus" size={16} /> New group
        </button>
      </div>
      {groups.length === 0 ? (
        <Empty icon="at" title="No user groups yet" action={<button className="btn primary" onClick={() => setCreating(true)}>Create the first group</button>}>
          Groups like @design or @oncall let people notify a whole team with one mention, and can add new members to channels automatically.
        </Empty>
      ) : (
        <GroupTable groups={groups} onOpen={setViewing} />
      )}
      {creating && <GroupEditor onClose={() => setCreating(false)} />}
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
