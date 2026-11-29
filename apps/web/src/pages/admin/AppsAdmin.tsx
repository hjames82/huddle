import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { ApiTokenInfo, InstalledAppRow } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { fullLabel, relLabel } from '../../lib/time';
import { useWorkspace } from '../../state/workspace';
import { Button } from '../../components/ui/Button';
import { Tag } from '../../components/ui/Badge';
import { SettingRow, Switch } from '../../components/ui/Field';
import { useConfirm } from '../../components/ui/Confirm';
import { useToast } from '../../components/ui/Toast';
import { Empty } from '../../components/Empty';
import { AppIcon } from '../../components/apps/Blocks';
import { ScopeChips } from '../../components/apps/bits';

/**
 * Admin → Apps: installed apps (scopes, who installed, last activity), pending install requests,
 * disable / uninstall, everyone's personal API tokens, and the workspace's app policies.
 */
export function AppsAdmin() {
  const { wid, workspace, refreshWorkspace } = useWorkspace();
  const ask = useConfirm();
  const toast = useToast();
  const [rows, setRows] = useState<InstalledAppRow[] | null>(null);
  const [tokens, setTokens] = useState<(ApiTokenInfo & { userId: string; userName: string })[]>([]);
  const [third, setThird] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const s = workspace.settings;
  const load = useCallback(
    () =>
      api
        .adminApps(wid)
        .then((r) => (setRows(r.apps), setTokens(r.personalTokens), setThird(r.thirdPartyAllowed)))
        .catch((e) => setErr(errMsg(e))),
    [wid],
  );
  useEffect(() => {
    load();
  }, [load]);

  async function run(fn: () => Promise<unknown>, ok?: string) {
    setErr(null);
    try {
      await fn();
      await load();
      if (ok) toast(ok, 'success');
    } catch (e) {
      setErr(errMsg(e));
    }
  }
  const setting = (patch: Record<string, unknown>) => run(async () => (await api.updateWorkspace(wid, { settings: patch as any }), await refreshWorkspace()), 'Saved');

  const pending = rows?.filter((r) => r.installation.status === 'pending') ?? [];
  const installed = rows?.filter((r) => r.installation.status !== 'pending') ?? [];

  return (
    <div className="policies apps-admin">
      <p className="muted">
        Apps add bots, slash commands, webhooks and interactive messages. A bot only sees conversations people add it to. <Link to={`/w/${wid}/apps`}>Browse or build apps</Link>.
      </p>
      {err && <div className="error-box">{err}</div>}
      {!third && <div className="inline-notice">The people who run this server turned off apps from other workspaces; only apps built here work.</div>}

      {pending.length > 0 && (
        <section className="card">
          <h3>Waiting for approval</h3>
          <ul className="app-list">
            {pending.map((r) => (
              <li key={r.installation.id} className="app-row">
                <AppIcon emoji={r.app.iconEmoji} color={r.app.iconColor} size={36} />
                <div className="grow">
                  <b>{r.app.name}</b> {r.external && <Tag>External</Tag>}
                  <div className="muted small">
                    Requested by {r.installation.installedByName ?? 'someone'} {relLabel(r.installation.createdAt)}
                  </div>
                  <ScopeChips scopes={r.installation.scopes} />
                </div>
                <Button size="sm" variant="ghost" onClick={() => run(() => api.setAppInstallStatus(wid, r.installation.id, 'disabled'), 'Request declined')}>
                  Decline
                </Button>
                <Button size="sm" variant="primary" onClick={() => run(() => api.setAppInstallStatus(wid, r.installation.id, 'active'), `${r.app.name} approved`)}>
                  Approve
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card">
        <h3>Installed apps</h3>
        {!rows ? (
          <p className="muted">Loading…</p>
        ) : installed.length === 0 ? (
          <Empty icon="apps" title="No apps installed">
            Apps people install show up here with what they’re allowed to do.
          </Empty>
        ) : (
          <table className="table admin-apps-table">
            <thead>
              <tr>
                <th>App</th>
                <th>Permissions</th>
                <th>Installed by</th>
                <th>Last activity</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {installed.map((r) => (
                <tr key={r.installation.id}>
                  <td>
                    <span className="app-cell">
                      <AppIcon emoji={r.app.iconEmoji} color={r.app.iconColor} size={28} />
                      <span>
                        <b>{r.app.name}</b> {r.installation.status === 'disabled' && <Tag tone="danger">Off</Tag>} {r.external && <Tag>External</Tag>}
                        <div className="muted small">{r.app.description}</div>
                      </span>
                    </span>
                  </td>
                  <td>
                    <ScopeChips scopes={r.installation.scopes} />
                  </td>
                  <td>
                    {r.installation.installedByName ?? '—'}
                    <div className="muted small" title={fullLabel(r.installation.createdAt)}>
                      {relLabel(r.installation.createdAt)}
                    </div>
                  </td>
                  <td>{r.installation.lastActivityAt ? <span title={fullLabel(r.installation.lastActivityAt)}>{relLabel(r.installation.lastActivityAt)}</span> : <span className="muted">Never</span>}</td>
                  <td className="row-actions">
                    {r.app.canManage && (
                      <Link className="btn sm ghost" to={`/w/${wid}/apps/${r.app.id}`}>
                        Settings
                      </Link>
                    )}
                    {r.installation.status === 'disabled' ? (
                      <Button size="sm" onClick={() => run(() => api.setAppInstallStatus(wid, r.installation.id, 'active'), `${r.app.name} turned on`)}>
                        Turn on
                      </Button>
                    ) : (
                      <Button size="sm" onClick={() => run(() => api.setAppInstallStatus(wid, r.installation.id, 'disabled'), `${r.app.name} turned off`)}>
                        Turn off
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="danger-ghost"
                      onClick={async () => {
                        if (await ask({ title: `Uninstall ${r.app.name}?`, body: 'Its bot leaves every channel, and its tokens and webhooks stop working. Its messages stay.', confirmLabel: 'Uninstall', danger: true }))
                          run(() => api.uninstallApp(wid, r.installation.id), `${r.app.name} uninstalled`);
                      }}
                    >
                      Uninstall
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card policy-group">
        <h3>Policies</h3>
        <SettingRow title="Who can build apps" description="Create apps in this workspace (“Build an app”). Guests never can.">
          <span className="select">
            <select aria-label="Who can build apps" value={s.whoCanCreateApps} onChange={(e) => setting({ whoCanCreateApps: e.target.value })}>
              <option value="everyone">Everyone</option>
              <option value="admins">Admins only</option>
            </select>
          </span>
        </SettingRow>
        <SettingRow title="Who can install apps" description="Add an app to this workspace, from its settings or through its install link.">
          <span className="select">
            <select aria-label="Who can install apps" value={s.whoCanInstallApps} onChange={(e) => setting({ whoCanInstallApps: e.target.value })}>
              <option value="everyone">Everyone</option>
              <option value="admins">Admins only</option>
            </select>
          </span>
        </SettingRow>
        <SettingRow title="Installs need admin approval" description="Members can still ask; an admin approves the request here.">
          <Switch on={s.appInstallsRequireApproval} label="Installs need admin approval" onChange={(v) => setting({ appInstallsRequireApproval: v })} />
        </SettingRow>
      </section>

      <section className="card">
        <h3>Personal API tokens</h3>
        <p className="muted small">Tokens people made for scripts (Profile → Account & security → API tokens). They act as that person, limited to their permissions.</p>
        {tokens.length === 0 ? (
          <p className="muted">No one has a token.</p>
        ) : (
          <ul className="cmd-list">
            {tokens.map((t) => (
              <li key={t.id}>
                <b>{t.userName}</b>
                <span className="grow muted small">
                  {t.name} · <code>{t.hint}</code> · {t.lastUsedAt ? `used ${relLabel(t.lastUsedAt)}` : 'never used'} · expires {t.expiresAt ? new Date(t.expiresAt).toLocaleDateString() : 'never'}
                </span>
                <Button
                  size="sm"
                  variant="danger-ghost"
                  onClick={async () => {
                    if (await ask({ title: `Revoke ${t.userName}’s token “${t.name}”?`, confirmLabel: 'Revoke', danger: true })) run(() => api.revokeApiToken(wid, t.id), 'Token revoked');
                  }}
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
