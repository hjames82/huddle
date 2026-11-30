import { Fragment, useEffect, useState } from 'react';
import type { PlatformWorkspaceDetail, WorkspaceStatusFilter } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { Avatar } from '../../components/Avatar';
import { Button } from '../../components/ui/Button';
import { Tag } from '../../components/ui/Badge';
import { Icon } from '../../components/ui/Icon';
import { Segmented } from '../../components/ui/Tabs';
import { useConfirm } from '../../components/ui/Confirm';
import { useToast } from '../../components/ui/Toast';
import { Empty } from '../../components/Empty';
import { Drawer, Pager, useLoad, When } from './bits';
import { WorkspaceStorage } from './WorkspaceStorage';

export function PlatformWorkspaces() {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<WorkspaceStatusFilter>('all');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const t = window.setTimeout(() => (setQuery(q.trim()), setPage(1)), 250);
    return () => window.clearTimeout(t);
  }, [q]);
  const { data, error, reload } = useLoad(() => api.platformWorkspaces({ q: query, status, page }), [query, status, page]);

  return (
    <>
      <p className="muted">Every workspace on this server. Open one to see its members and settings, suspend it, or hand it to a new owner.</p>
      <div className="toolbar">
        <label className="input-with-icon">
          <Icon name="search" size={16} />
          <input type="search" placeholder="Search by name or URL" aria-label="Search workspaces" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <Segmented
          label="Status"
          value={status}
          onChange={(v) => (setStatus(v), setPage(1))}
          items={[
            { id: 'all', label: 'All' },
            { id: 'active', label: 'Active' },
            { id: 'suspended', label: 'Suspended' },
          ]}
        />
      </div>
      {error && <div className="error-box">{error}</div>}
      {!data ? (
        <p className="muted">Loading…</p>
      ) : data.items.length === 0 ? (
        <Empty icon="layers" title={query || status !== 'all' ? 'No workspaces match' : 'No workspaces yet'} />
      ) : (
        <>
          <div className="table-wrap">
            <table className="table platform-table reflow">
              <thead>
                <tr>
                  <th>Workspace</th>
                  <th className="right">Members</th>
                  <th>Owners</th>
                  <th>Created</th>
                  <th>Last activity</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((w) => (
                  <tr key={w.id} tabIndex={0} onClick={() => setOpen(w.id)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setOpen(w.id))} aria-label={`Open ${w.name}`}>
                    <td>
                      <div>
                        <b>{w.name}</b>
                      </div>
                      <div className="muted small">{w.slug}</div>
                    </td>
                    <td className="right" data-label="Members">{w.members.toLocaleString()}</td>
                    <td className="owners-cell" data-label="Owners" title={w.owners.map((o) => o.email).join(', ')}>
                      {w.owners.map((o) => o.name).join(', ') || <span className="muted">None</span>}
                    </td>
                    <td className="muted small" data-label="Created">{new Date(w.createdAt).toLocaleDateString()}</td>
                    <td className="small" data-label="Last activity">
                      <When iso={w.lastActivityAt} />
                    </td>
                    <td data-label="Status">{w.suspended ? <Tag tone="warn">Suspended</Tag> : <Tag>Active</Tag>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
        </>
      )}
      {open && <WorkspaceDrawer id={open} onClose={() => setOpen(null)} onChanged={reload} onDeleted={() => (setOpen(null), reload())} />}
    </>
  );
}

function WorkspaceDrawer({ id, onClose, onChanged, onDeleted }: { id: string; onClose: () => void; onChanged: () => void; onDeleted: () => void }) {
  const ask = useConfirm();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => api.platformWorkspace(id).then((r) => r.workspace), [id]);
  const [reason, setReason] = useState('');
  const [newOwner, setNewOwner] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function run(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      toast(done, 'success');
      await reload();
      onChanged();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const w: PlatformWorkspaceDetail | null = data;
  const candidates = w?.people.filter((p) => p.role !== 'owner' && p.role !== 'guest' && !p.deactivated) ?? [];

  return (
    <Drawer title={w?.name ?? 'Workspace'} subtitle={w ? `${w.slug} · created ${new Date(w.createdAt).toLocaleDateString()}` : undefined} onClose={onClose}>
      {error && <div className="error-box">{error}</div>}
      {!w ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          {w.suspended && (
            <div className="platform-notice" role="status">
              <Icon name="warning" size={16} />
              <div className="grow">
                <b>Suspended</b> <When iso={w.suspendedAt} />. Nobody can use this workspace until you lift the suspension.
                {w.suspendedReason && <div>Reason: {w.suspendedReason}</div>}
              </div>
            </div>
          )}
          <div className="platform-notice info" role="note">
            <Icon name="lock" size={16} />
            <div className="grow">Messages and files stay private: the platform console shows counts only, never content.</div>
          </div>
          {err && <div className="error-box">{err}</div>}

          <section className="drawer-section">
            <h3>At a glance</h3>
            <dl className="fact-list">
              <dt>Members</dt>
              <dd>{w.members.toLocaleString()}</dd>
              <dt>Channels</dt>
              <dd>{w.channels.toLocaleString()}</dd>
              <dt>Messages in 7 days</dt>
              <dd>{w.messages7d.toLocaleString()}</dd>
              <dt>Last activity</dt>
              <dd>
                <When iso={w.lastActivityAt} />
              </dd>
            </dl>
          </section>

          <WorkspaceStorage id={w.id} name={w.name} />

          <section className="drawer-section">
            <h3>Settings (read-only)</h3>
            <dl className="fact-list">
              {w.settingsSummary.map((s) => (
                <Fragment key={s.label}>
                  <dt>{s.label}</dt>
                  <dd>{s.value}</dd>
                </Fragment>
              ))}
            </dl>
          </section>

          <section className="drawer-section">
            <h3>People ({w.people.length})</h3>
            <ul className="people-list">
              {w.people.map((p) => (
                <li key={p.id}>
                  <Avatar name={p.name} id={p.id} size={28} />
                  <div className="grow">
                    <div>{p.name}</div>
                    <div className="muted small">{p.email}</div>
                  </div>
                  {p.deactivated ? <Tag>Deactivated</Tag> : <Tag tone={p.role === 'owner' ? 'accent' : undefined}>{p.role}</Tag>}
                </li>
              ))}
            </ul>
          </section>

          <section className="drawer-section">
            <h3>Actions</h3>
            <div className="action-list">
              <div className="action-row">
                <div>
                  <b>Transfer ownership</b>
                  <span className="hint">The person becomes the owner; current owners become admins.</span>
                  <div className="action-form">
                    <span className="select">
                      <select value={newOwner} onChange={(e) => setNewOwner(e.target.value)} aria-label="New owner">
                        <option value="">Choose a member…</option>
                        {candidates.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.email})
                          </option>
                        ))}
                      </select>
                    </span>
                    <Button
                      disabled={!newOwner || busy}
                      onClick={async () => {
                        const p = candidates.find((c) => c.id === newOwner);
                        if (p && (await ask({ title: `Make ${p.name} the owner?`, body: `${p.name} gets full control of ${w.name}. Current owners become admins.`, confirmLabel: 'Transfer ownership' })))
                          run(() => api.platformTransferOwnership(w.id, p.id), `${p.name} now owns ${w.name}`).then(() => setNewOwner(''));
                      }}
                    >
                      Transfer
                    </Button>
                  </div>
                </div>
              </div>

              {w.suspended ? (
                <div className="action-row">
                  <div>
                    <b>Lift the suspension</b>
                    <span className="hint">Members can use the workspace again straight away.</span>
                  </div>
                  <Button variant="primary" disabled={busy} onClick={() => run(() => api.platformUnsuspendWorkspace(w.id), `${w.name} is active again`)}>
                    Unsuspend
                  </Button>
                </div>
              ) : (
                <div className="action-row danger">
                  <div>
                    <b>Suspend</b>
                    <span className="hint">Blocks everyone — web, mobile and realtime — with “This workspace is suspended”. Nothing is deleted.</span>
                    <div className="action-form">
                      <input placeholder="Reason (for the audit log)" aria-label="Reason for suspending" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
                      <Button
                        variant="danger"
                        disabled={!reason.trim() || busy}
                        onClick={async () => {
                          if (await ask({ title: `Suspend ${w.name}?`, body: `All ${w.members} members lose access immediately until you lift it.`, confirmLabel: 'Suspend', danger: true }))
                            run(() => api.platformSuspendWorkspace(w.id, reason.trim()), `${w.name} is suspended`).then(() => setReason(''));
                        }}
                      >
                        Suspend
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              <div className="action-row danger">
                <div>
                  <b>Delete workspace</b>
                  <span className="hint">Permanently deletes its channels, messages and files. This can’t be undone.</span>
                </div>
                <Button
                  variant="danger"
                  disabled={busy}
                  onClick={async () => {
                    if (
                      await ask({
                        title: `Delete ${w.name}?`,
                        body: `Everything in ${w.name} is deleted for its ${w.members} members, forever.`,
                        confirmLabel: 'Delete workspace',
                        danger: true,
                        typeToConfirm: w.name,
                      })
                    ) {
                      setBusy(true);
                      api
                        .platformDeleteWorkspace(w.id, w.name)
                        .then(() => (toast(`${w.name} was deleted`, 'success'), onDeleted()))
                        .catch((e) => setErr(errMsg(e)))
                        .finally(() => setBusy(false));
                    }
                  }}
                >
                  Delete
                </Button>
              </div>
            </div>
          </section>
        </>
      )}
    </Drawer>
  );
}
