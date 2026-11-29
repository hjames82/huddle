import { DATAIO_ACTIVE_STATUSES, formatBytes, type ExportReport } from '@huddle/shared';
import { useState } from 'react';
import { api, errMsg } from '../lib/api';
import { relLabel } from '../lib/time';
import { downloadJob, pct, useDataioJobs } from '../lib/dataio';
import { useWorkspace } from '../state/workspace';
import { Button } from './ui/Button';
import { Icon } from './ui/Icon';
import { useToast } from './ui/Toast';

/** Preferences → Your data: "Download my data" (profile, messages you wrote, your files) for this workspace. */
export function MyDataPanel() {
  const { wid, workspace } = useWorkspace();
  const { jobs, upsert } = useDataioJobs(wid, 'personal_export');
  const toast = useToast();
  const [err, setErr] = useState<string | null>(null);
  const active = jobs?.find((j) => DATAIO_ACTIVE_STATUSES.includes(j.status));
  const ready = jobs?.find((j) => j.status === 'done' && (!j.expiresAt || Date.parse(j.expiresAt) > Date.now()));

  return (
    <div className="appearance">
      <section>
        <h3>Download my data</h3>
        <p className="hint">
          A ZIP with your profile, every message you wrote in {workspace.name} (with where you posted it), your reactions and the files you uploaded — as JSON and CSV. It’s prepared in the background;
          we’ll email you when it’s ready.
        </p>
        {err && <div className="error-box">{err}</div>}
        {active ? (
          <div className="dataio-progress" role="status" aria-live="polite">
            <div className="dataio-progress-row">
              <span>{active.progress?.phase ?? 'Preparing your archive…'}</span>
              <span className="muted">{active.progress && active.progress.total > 1 ? `${pct(active.progress.done, active.progress.total)}%` : ''}</span>
            </div>
            <div className="dataio-bar">
              <span className="indeterminate" style={{ width: '30%' }} />
            </div>
          </div>
        ) : (
          <div className="row-gap">
            <Button
              variant={ready ? 'secondary' : 'primary'}
              icon="archive"
              onClick={() =>
                api.startPersonalExport(wid).then(
                  (r) => (upsert(r.job), setErr(null)),
                  (e) => setErr(errMsg(e)),
                )
              }
            >
              {ready ? 'Prepare a new archive' : 'Prepare my archive'}
            </Button>
            {ready && (
              <Button variant="primary" icon="download" onClick={() => downloadJob(wid, ready.id).catch((e) => toast(errMsg(e), 'error'))}>
                Download ({formatBytes((ready.report as ExportReport | null)?.bytes ?? ready.size ?? 0)})
              </Button>
            )}
          </div>
        )}
        {ready && (
          <p className="hint">
            <Icon name="clock" size={14} /> Prepared {relLabel(ready.finishedAt ?? ready.createdAt)}
            {ready.expiresAt ? `, available until ${new Date(ready.expiresAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}` : ''}.
          </p>
        )}
        {jobs?.[0]?.status === 'failed' && <div className="error-box">The last archive couldn’t be prepared{jobs[0].error ? `: ${jobs[0].error}` : ''}.</div>}
      </section>
    </div>
  );
}
