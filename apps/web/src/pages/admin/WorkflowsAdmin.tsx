import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { AdminWorkflowRow } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { fullLabel, relLabel } from '../../lib/time';
import { useWorkspace } from '../../state/workspace';
import { Button } from '../../components/ui/Button';
import { Tag } from '../../components/ui/Badge';
import { SettingRow } from '../../components/ui/Field';
import { useConfirm } from '../../components/ui/Confirm';
import { useToast } from '../../components/ui/Toast';
import { Empty } from '../../components/Empty';
import { RunStatus } from '../workflows/bits';

/** Admin → Workflows: every workflow (owner, trigger, last run, failures), turn one off; who can build; the schedule time zone. */
export function WorkflowsAdmin() {
  const { wid, workspace, refreshWorkspace } = useWorkspace();
  const ask = useConfirm();
  const toast = useToast();
  const [rows, setRows] = useState<AdminWorkflowRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tz, setTz] = useState(workspace.settings.workflowsTimezone);
  const s = workspace.settings;
  const load = useCallback(() => api.adminWorkflows(wid).then((r) => setRows(r.workflows)).catch((e) => setErr(errMsg(e))), [wid]);
  useEffect(() => {
    load();
  }, [load]);
  const setting = (patch: Record<string, unknown>) =>
    api
      .updateWorkspace(wid, { settings: patch as any })
      .then(() => refreshWorkspace())
      .then(() => toast('Saved', 'success'))
      .catch((e) => setErr(errMsg(e)));

  return (
    <div className="policies wf-admin">
      <p className="muted">
        Workflows run with the permissions of the person who published them. Turning one off here stops it everywhere, cancels runs that are waiting, and only an admin can turn it back on. <Link to={`/w/${wid}/workflows`}>Open Workflows</Link>.
      </p>
      {err && <div className="error-box">{err}</div>}
      <section className="card">
        <h3>All workflows</h3>
        {!rows ? (
          <p className="muted">Loading…</p>
        ) : rows.length === 0 ? (
          <Empty icon="flow" title="No workflows yet">
            Workflows people build show up here with their owner, trigger and recent runs.
          </Empty>
        ) : (
          <table className="table wf-admin-table">
            <thead>
              <tr>
                <th>Workflow</th>
                <th>Owner</th>
                <th>Trigger</th>
                <th>Last run</th>
                <th>Failures (7 days)</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <span className="app-cell">
                      <span className="wf-emoji sm" aria-hidden>
                        {r.iconEmoji ?? '⚡'}
                      </span>
                      <span>
                        <b>{r.name}</b> {!r.published && <Tag>Draft</Tag>} {r.adminDisabled ? <Tag tone="danger">Turned off by admin</Tag> : !r.enabled && <Tag>Off</Tag>}
                      </span>
                    </span>
                  </td>
                  <td>{r.ownerName ?? '—'}</td>
                  <td className="small">{r.triggerSummary}</td>
                  <td>
                    {r.lastRunAt ? (
                      <span title={fullLabel(r.lastRunAt)}>
                        {r.lastRunStatus && <RunStatus status={r.lastRunStatus} />} {relLabel(r.lastRunAt)}
                      </span>
                    ) : (
                      <span className="muted">Never</span>
                    )}
                  </td>
                  <td>{r.failures7d ? <Tag tone="danger">{`${r.failures7d} of ${r.runs7d}`}</Tag> : <span className="muted">{r.runs7d ? `0 of ${r.runs7d}` : '—'}</span>}</td>
                  <td className="row-actions">
                    <Link className="btn sm ghost" to={`/w/${wid}/workflows/${r.id}`}>
                      Open
                    </Link>
                    {r.adminDisabled ? (
                      <Button size="sm" onClick={() => api.adminSetWorkflowDisabled(wid, r.id, false).then(load).then(() => toast(`${r.name} can run again`))}>
                        Allow
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="danger-ghost"
                        onClick={async () => {
                          if (await ask({ title: `Turn off ${r.name}?`, body: 'It stops running, waiting runs are cancelled, and its owner can’t turn it back on.', confirmLabel: 'Turn off', danger: true }))
                            api.adminSetWorkflowDisabled(wid, r.id, true).then(load).then(() => toast(`${r.name} turned off`)).catch((e) => setErr(errMsg(e)));
                        }}
                      >
                        Turn off
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className="card policy-group">
        <h3>Policies</h3>
        <SettingRow title="Who can build workflows" description="Create, edit and publish workflows. Guests never can; anyone can use published shortcuts.">
          <span className="select">
            <select aria-label="Who can build workflows" value={s.whoCanCreateWorkflows} onChange={(e) => setting({ whoCanCreateWorkflows: e.target.value })}>
              <option value="everyone">Everyone</option>
              <option value="admins">Admins only</option>
            </select>
          </span>
        </SettingRow>
        <SettingRow title="Time zone for schedules" description="Scheduled workflows run at their time in this zone (IANA name, e.g. Europe/Berlin), unless a workflow sets its own.">
          <input className="input" aria-label="Time zone for schedules" value={tz} maxLength={64} onChange={(e) => setTz(e.target.value)} onBlur={() => tz !== s.workflowsTimezone && setting({ workflowsTimezone: tz.trim() || 'UTC' })} />
        </SettingRow>
      </section>
    </div>
  );
}
