import { useState } from 'react';
import { canDeleteCustomEmoji, type Audience } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { relLabel, fullLabel } from '../../lib/time';
import { useWorkspace } from '../../state/workspace';
import { useEmoji } from '../../state/emoji';
import { AddEmojiModal } from '../../components/AddEmojiModal';
import { Empty } from '../../components/Empty';
import { useConfirm } from '../../components/ui/Confirm';

/** Admin → Emoji: who can add custom emoji, and the list of custom emoji with remove. */
export function EmojiAdmin() {
  const ask = useConfirm();
  const { wid, me, workspace, memberMap, refreshWorkspace } = useWorkspace();
  const { custom, imageUrl, refresh } = useEmoji();
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function setWho(v: Audience) {
    setSaving(true);
    setErr(null);
    try {
      await api.updateWorkspace(wid, { settings: { whoCanAddEmoji: v } });
      await refreshWorkspace();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: string, name: string) {
    if (!(await ask({ title: `Remove :${name}:?`, body: 'Messages that use it will show the name as text.', confirmLabel: 'Remove', danger: true }))) return;
    try {
      await api.deleteCustomEmoji(wid, id);
      await refresh();
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  const list = custom.filter((e) => e.name.includes(filter.trim().toLowerCase()));

  return (
    <div className="emoji-admin">
      <section className="card policy-group">
        <h3>Custom emoji</h3>
        <div className="setting-row">
          <div>
            <b>Who can add custom emoji</b>
            <div className="hint">Admins can always remove any custom emoji. People can remove the ones they added. Guests can't add emoji.</div>
          </div>
          <div className="setting-control">
            <select value={workspace.settings.whoCanAddEmoji} disabled={saving} onChange={(e) => setWho(e.target.value as Audience)} aria-label="Who can add custom emoji">
              <option value="everyone">Everyone (except guests)</option>
              <option value="admins">Admins only</option>
            </select>
          </div>
        </div>
        {err && <div className="error-box">{err}</div>}
      </section>

      <div className="emoji-admin-head">
        <input type="search" placeholder="Filter emoji" aria-label="Filter emoji" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <span className="muted small">{custom.length} custom emoji</span>
        <span className="grow" />
        <button className="btn primary" onClick={() => setAdding(true)}>
          Add emoji
        </button>
      </div>

      {custom.length === 0 ? (
        <Empty icon="smile" title="No custom emoji yet">
          Add your team's logos, inside jokes and reactions. They show up in the emoji picker for everyone.
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Emoji</th>
                <th>Name</th>
                <th>Added by</th>
                <th>Added</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {list.map((e) => (
                <tr key={e.id}>
                  <td>
                    <img className="emoji-admin-img" src={imageUrl(e)} alt={`:${e.name}:`} />
                  </td>
                  <td>
                    <code>:{e.name}:</code>
                  </td>
                  <td>{(e.createdBy && memberMap.get(e.createdBy)?.displayName) || 'Former member'}</td>
                  <td className="muted small" title={fullLabel(e.createdAt)}>{relLabel(e.createdAt)}</td>
                  <td className="right">
                    {canDeleteCustomEmoji(me.role, me.userId, e) && (
                      <button className="btn sm danger-ghost" onClick={() => remove(e.id, e.name)}>
                        Remove
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && <AddEmojiModal onClose={() => setAdding(false)} />}
    </div>
  );
}
