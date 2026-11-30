import { Fragment, useEffect, useState } from 'react';
import type { PlatformUserDetail } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useAuth } from '../../state/auth';
import { Avatar } from '../../components/Avatar';
import { Button } from '../../components/ui/Button';
import { Tag } from '../../components/ui/Badge';
import { Icon } from '../../components/ui/Icon';
import { Segmented } from '../../components/ui/Tabs';
import { useConfirm } from '../../components/ui/Confirm';
import { useToast } from '../../components/ui/Toast';
import { Empty } from '../../components/Empty';
import { Drawer, Pager, useLoad, When } from './bits';

type Filter = 'all' | 'disabled' | 'admins' | 'unverified';

export function PlatformUsers() {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const t = window.setTimeout(() => (setQuery(q.trim()), setPage(1)), 250);
    return () => window.clearTimeout(t);
  }, [q]);
  const { data, error, reload } = useLoad(() => api.platformUsers({ q: query, filter, page }), [query, filter, page]);

  return (
    <>
      <p className="muted">Everyone with an account on this server, across all workspaces.</p>
      <div className="toolbar">
        <label className="input-with-icon">
          <Icon name="search" size={16} />
          <input type="search" placeholder="Search by name or email" aria-label="Search people" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <Segmented
          label="Show"
          value={filter}
          onChange={(v) => (setFilter(v), setPage(1))}
          items={[
            { id: 'all', label: 'Everyone' },
            { id: 'admins', label: 'Platform admins' },
            { id: 'unverified', label: 'Unconfirmed email' },
            { id: 'disabled', label: 'Disabled' },
          ]}
        />
      </div>
      {error && <div className="error-box">{error}</div>}
      {!data ? (
        <p className="muted">Loading…</p>
      ) : data.items.length === 0 ? (
        <Empty icon="users" title="No one matches" />
      ) : (
        <>
          <div className="table-wrap">
            <table className="table platform-table reflow">
              <thead>
                <tr>
                  <th>Person</th>
                  <th className="right">Workspaces</th>
                  <th>Joined</th>
                  <th>Last seen</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((u) => (
                  <tr key={u.id} tabIndex={0} className={u.disabled ? 'dim' : ''} onClick={() => setOpen(u.id)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setOpen(u.id))} aria-label={`Open ${u.displayName}`}>
                    <td>
                      <div className="person-cell">
                        <Avatar name={u.displayName} id={u.id} size={30} />
                        <div>
                          <div>{u.displayName}</div>
                          <div className="muted small">{u.email}</div>
                        </div>
                      </div>
                    </td>
                    <td className="right" data-label="Workspaces">{u.workspaces}</td>
                    <td className="muted small" data-label="Joined">{new Date(u.createdAt).toLocaleDateString()}</td>
                    <td className="small" data-label="Last seen">
                      <When iso={u.lastSeenAt} />
                    </td>
                    <td data-label="Status">
                      <span className="tags">
                        {u.isPlatformAdmin && <Tag tone="accent">Platform admin</Tag>}
                        {u.disabled && <Tag tone="danger">Disabled</Tag>}
                        {!u.emailVerified && <Tag tone="warn">Unconfirmed</Tag>}
                        {u.twoFactorEnabled && <Tag>2FA</Tag>}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
        </>
      )}
      {open && <UserDrawer id={open} onClose={() => setOpen(null)} onChanged={reload} onDeleted={() => (setOpen(null), reload())} />}
    </>
  );
}

function UserDrawer({ id, onClose, onChanged, onDeleted }: { id: string; onClose: () => void; onChanged: () => void; onDeleted: () => void }) {
  const { user: me } = useAuth();
  const ask = useConfirm();
  const toast = useToast();
  const { data, error, reload } = useLoad(() => api.platformUser(id).then((r) => r.user), [id]);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const u: PlatformUserDetail | null = data;
  const self = u?.id === me?.id;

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

  return (
    <Drawer title={u?.displayName ?? 'Account'} subtitle={u?.email} onClose={onClose}>
      {error && <div className="error-box">{error}</div>}
      {!u ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          {u.disabled && (
            <div className="platform-notice" role="status">
              <Icon name="warning" size={16} />
              <div className="grow">
                <b>Disabled</b> <When iso={u.disabledAt} />. They can’t sign in.
                {u.disabledReason && <div>Reason: {u.disabledReason}</div>}
              </div>
            </div>
          )}
          {err && <div className="error-box">{err}</div>}
          <section className="drawer-section">
            <h3>Account</h3>
            <dl className="fact-list">
              <dt>Email</dt>
              <dd>
                {u.emailVerified ? 'Confirmed' : <Tag tone="warn">Not confirmed</Tag>}
              </dd>
              <dt>Two-factor authentication</dt>
              <dd>{u.twoFactorEnabled ? 'On' : 'Off'}</dd>
              <dt>Sign-in</dt>
              <dd>{[u.hasPassword && 'Password', u.googleLinked && 'Google', u.appleLinked && 'Apple'].filter(Boolean).join(', ') || 'None'}</dd>
              <dt>Active sessions</dt>
              <dd>{u.activeSessions}</dd>
              <dt>Last seen</dt>
              <dd>
                <When iso={u.lastSeenAt} />
              </dd>
              <dt>Platform admin</dt>
              <dd>{u.isPlatformAdmin ? 'Yes' : 'No'}</dd>
            </dl>
          </section>

          <section className="drawer-section">
            <h3>Workspaces ({u.memberships.length})</h3>
            {u.memberships.length === 0 ? (
              <p className="muted small">Not in any workspace.</p>
            ) : (
              <ul className="people-list">
                {u.memberships.map((m) => (
                  <li key={m.workspaceId}>
                    <span className="integration-icon" aria-hidden>
                      <Icon name="layers" size={14} />
                    </span>
                    <div className="grow">
                      <div>{m.workspaceName}</div>
                      {m.soleOwner && <div className="muted small">Only owner</div>}
                    </div>
                    {m.deactivated ? <Tag>Deactivated</Tag> : <Tag tone={m.role === 'owner' ? 'accent' : undefined}>{m.role}</Tag>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="drawer-section">
            <h3>Actions</h3>
            {self && <p className="muted small">Some actions aren’t available on your own account. Use Preferences → Security instead.</p>}
            <div className="action-list">
              {!u.emailVerified && (
                <div className="action-row">
                  <div>
                    <b>Email not confirmed</b>
                    <span className="hint">Send a new confirmation link, or mark the address confirmed yourself.</span>
                  </div>
                  <Button size="sm" disabled={busy} onClick={() => run(() => api.platformUserAction(u.id, 'resend-verification'), 'Confirmation email sent')}>
                    Resend link
                  </Button>
                  <Button size="sm" disabled={busy} onClick={() => run(() => api.platformUserAction(u.id, 'verify-email'), 'Email marked as confirmed')}>
                    Mark confirmed
                  </Button>
                </div>
              )}
              {!self && (
                <div className="action-row">
                  <div>
                    <b>Sign out everywhere</b>
                    <span className="hint">{u.activeSessions ? `Ends ${u.activeSessions === 1 ? 'their session' : `all ${u.activeSessions} sessions`} on every device.` : 'They aren’t signed in anywhere right now.'}</span>
                  </div>
                  <Button size="sm" disabled={busy || u.activeSessions === 0} onClick={() => run(() => api.platformUserAction(u.id, 'sign-out'), `${u.displayName} was signed out everywhere`)}>
                    Sign out
                  </Button>
                </div>
              )}
              {!self && u.twoFactorEnabled && (
                <div className="action-row">
                  <div>
                    <b>Reset two-factor authentication</b>
                    <span className="hint">For a lost phone. Turns 2FA off and signs them out; they can set it up again.</span>
                  </div>
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={async () => {
                      if (await ask({ title: `Reset 2FA for ${u.displayName}?`, body: 'Only do this after confirming who is asking. They are signed out everywhere.', confirmLabel: 'Reset 2FA', danger: true }))
                        run(() => api.platformUserAction(u.id, 'reset-2fa'), 'Two-factor authentication was reset');
                    }}
                  >
                    Reset 2FA
                  </Button>
                </div>
              )}
              <div className="action-row">
                <div>
                  <b>{u.isPlatformAdmin ? 'Platform admin' : 'Make platform admin'}</b>
                  <span className="hint">{u.isPlatformAdmin ? 'Has full control of this server, like you.' : 'Gives full control of this server: every workspace, account and integration.'}</span>
                </div>
                {u.isPlatformAdmin ? (
                  <Button
                    size="sm"
                    variant="danger-ghost"
                    disabled={busy || self}
                    title={self ? 'Ask another platform admin to remove your access' : undefined}
                    onClick={async () => {
                      if (await ask({ title: `Remove ${u.displayName} as platform admin?`, confirmLabel: 'Remove access', danger: true }))
                        run(() => api.platformSetAdmin(u.id, false), `${u.displayName} is no longer a platform admin`);
                    }}
                  >
                    Remove access
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    disabled={busy || u.disabled}
                    onClick={async () => {
                      if (await ask({ title: `Make ${u.displayName} a platform admin?`, body: 'They will be able to manage every workspace and account on this server.', confirmLabel: 'Make platform admin' }))
                        run(() => api.platformSetAdmin(u.id, true), `${u.displayName} is now a platform admin`);
                    }}
                  >
                    Grant
                  </Button>
                )}
              </div>
              {!self &&
                (u.disabled ? (
                  <div className="action-row">
                    <div>
                      <b>Re-enable account</b>
                      <span className="hint">They can sign in again.</span>
                    </div>
                    <Button size="sm" variant="primary" disabled={busy} onClick={() => run(() => api.platformUserAction(u.id, 'enable'), `${u.displayName} can sign in again`)}>
                      Enable
                    </Button>
                  </div>
                ) : (
                  <div className="action-row danger">
                    <div>
                      <b>Disable account</b>
                      <span className="hint">Blocks sign-in on this whole server and ends every session right away. Nothing is deleted.</span>
                      <div className="action-form">
                        <input placeholder="Reason (optional, for the audit log)" aria-label="Reason for disabling" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
                        <Button
                          variant="danger"
                          disabled={busy}
                          onClick={async () => {
                            if (await ask({ title: `Disable ${u.displayName}?`, body: 'They are signed out everywhere and can’t sign in until you enable the account again.', confirmLabel: 'Disable', danger: true }))
                              run(() => api.platformUserAction(u.id, 'disable', { reason: reason.trim() || undefined }), `${u.displayName} was disabled`).then(() => setReason(''));
                          }}
                        >
                          Disable
                        </Button>
                      </div>
                    </div>
                  </div>
                ))}
              {!self && (
                <div className="action-row danger">
                  <div>
                    <b>Delete account</b>
                    {u.soleOwnerOf.length ? (
                      <span className="hint">
                        Not possible yet: {u.displayName} is the only owner of{' '}
                        {u.soleOwnerOf.map((w, i) => (
                          <Fragment key={w.id}>
                            {i > 0 && ', '}
                            <b>{w.name}</b>
                          </Fragment>
                        ))}
                        . Transfer ownership in Workspaces, or delete {u.soleOwnerOf.length === 1 ? 'that workspace' : 'those workspaces'}, first.
                      </span>
                    ) : (
                      <span className="hint">Permanently deletes the account and the messages they wrote. This can’t be undone.</span>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={busy || u.soleOwnerOf.length > 0}
                    onClick={async () => {
                      if (await ask({ title: `Delete ${u.displayName}?`, body: 'Their account, memberships and messages are deleted forever.', confirmLabel: 'Delete account', danger: true, typeToConfirm: u.email })) {
                        setBusy(true);
                        api
                          .platformDeleteUser(u.id, u.email)
                          .then(() => (toast(`${u.displayName}’s account was deleted`, 'success'), onDeleted()))
                          .catch((e) => setErr(errMsg(e)))
                          .finally(() => setBusy(false));
                      }
                    }}
                  >
                    Delete
                  </Button>
                </div>
              )}
            </div>
          </section>
        </>
      )}
    </Drawer>
  );
}
