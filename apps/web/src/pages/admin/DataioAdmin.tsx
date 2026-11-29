import { useEffect, useMemo, useRef, useState } from 'react';
import {
  canExportDirectMessages,
  canExportWorkspace,
  DATAIO_ACTIVE_STATUSES,
  dataioStatusLabel,
  formatBytes,
  type DataioJob,
  type ExportReport,
  type ImportedPlaceholder,
  type ImportPreview,
  type ImportReport,
} from '@huddle/shared';
import { OwnerOnlyTag } from './HardenAdmin';
import { api, errMsg } from '../../lib/api';
import { fullLabel, relLabel } from '../../lib/time';
import { downloadJob, pct, uploadWithProgress, useDataioJobs } from '../../lib/dataio';
import { useWorkspace } from '../../state/workspace';
import { Button } from '../../components/ui/Button';
import { SettingRow, Switch } from '../../components/ui/Field';
import { Tag } from '../../components/ui/Badge';
import { Icon } from '../../components/ui/Icon';
import { useConfirm } from '../../components/ui/Confirm';
import { useToast } from '../../components/ui/Toast';

type Status = Awaited<ReturnType<typeof api.dataioStatus>>;

/**
 * Admin → Import & export: bring a Slack workspace in (upload, preview, import with live progress,
 * report, imported people), export the workspace as a Slack-compatible ZIP, and the switches for
 * email into channels and RSS feeds.
 */
export function DataioAdmin() {
  const { wid } = useWorkspace();
  const [status, setStatus] = useState<Status | null>(null);
  useEffect(() => {
    api.dataioStatus(wid).then(setStatus, () => {});
  }, [wid]);
  return (
    <div className="policies dataio">
      <p className="muted">Move your history into Huddle, or take it with you. Imports and exports run in the background — you can leave this page and come back.</p>
      <SlackImport maxUploadMb={status?.maxUploadMb ?? 2048} />
      <Placeholders />
      <WorkspaceExport ttlDays={status?.exportTtlDays ?? 7} />
      <Integrations status={status} />
    </div>
  );
}

// ---------------------------------------------------------------- import

function Progress({ job }: { job: DataioJob }) {
  const p = job.progress;
  const value = p ? pct(p.done, p.total) : 0;
  return (
    <div className="dataio-progress" role="status" aria-live="polite">
      <div className="dataio-progress-row">
        <span>{p?.phase ?? dataioStatusLabel(job.status)}</span>
        <span className="muted">{p && p.total > 1 ? `${value}%` : ''}</span>
      </div>
      <div className="dataio-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-label="Progress">
        <span style={{ width: `${p && p.total > 1 ? value : 8}%` }} className={!p || p.total <= 1 ? 'indeterminate' : undefined} />
      </div>
    </div>
  );
}

function SlackImport({ maxUploadMb }: { maxUploadMb: number }) {
  const { wid, refreshChannels, refreshMembers } = useWorkspace();
  const { jobs, upsert, remove } = useDataioJobs(wid, 'slack_import');
  const toast = useToast();
  const ask = useConfirm();
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [downloadFiles, setDownloadFiles] = useState(false);
  const [includeDms, setIncludeDms] = useState(true);
  const current = jobs?.find((j) => DATAIO_ACTIVE_STATUSES.includes(j.status) || j.status === 'ready') ?? null;
  const history = (jobs ?? []).filter((j) => j !== current);
  const lastDone = useRef<string | null>(null);

  useEffect(() => {
    // When an import finishes, refresh the sidebar and people so new channels show up at once.
    const done = jobs?.find((j) => j.status === 'done');
    if (done && lastDone.current && lastDone.current !== done.id) {
      refreshChannels();
      refreshMembers();
    }
    if (done) lastDone.current = done.id;
    else if (jobs) lastDone.current = '';
  }, [jobs, refreshChannels, refreshMembers]);

  async function pick(file: File | undefined) {
    if (!file) return;
    setErr(null);
    if (!/\.zip$/i.test(file.name)) return setErr('Choose the .zip file Slack gave you.');
    if (file.size > maxUploadMb * 1024 * 1024) return setErr(`That file is larger than ${maxUploadMb} MB.`);
    setUploading(0);
    try {
      upsert(await uploadWithProgress(wid, file, setUploading));
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setUploading(null);
      if (input.current) input.current.value = '';
    }
  }

  async function run(fn: () => Promise<{ job: DataioJob } | void>) {
    setErr(null);
    try {
      const r = await fn();
      if (r) upsert(r.job);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  return (
    <section className="card policy-group" aria-labelledby="slack-import-h">
      <div className="integration-head">
        <span className="integration-icon" aria-hidden>
          <Icon name="upload" size={18} />
        </span>
        <h3 className="grow" id="slack-import-h">
          Import from Slack
        </h3>
        {current && <Tag tone={current.status === 'ready' ? 'accent' : undefined}>{dataioStatusLabel(current.status)}</Tag>}
      </div>
      <p className="muted small">
        In Slack, open <b>Tools &amp; settings → Workspace settings → Import/Export data → Export</b>, then upload the ZIP here. People are matched by email; anyone not in Huddle yet keeps their name on
        their messages and gets their history when they join with that email. Importing the same export again never duplicates anything.
      </p>
      {err && <div className="error-box">{err}</div>}

      {!current && (
        <div
          className={`dataio-drop ${uploading !== null ? 'busy' : ''}`}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (uploading === null) pick(e.dataTransfer.files[0]);
          }}
        >
          {uploading !== null ? (
            <div className="dataio-progress" role="status">
              <div className="dataio-progress-row">
                <span>Uploading…</span>
                <span className="muted">{Math.round(uploading * 100)}%</span>
              </div>
              <div className="dataio-bar">
                <span style={{ width: `${Math.round(uploading * 100)}%` }} />
              </div>
            </div>
          ) : (
            <>
              <Icon name="archive" size={22} />
              <div className="grow">
                <b>Drop a Slack export here</b>
                <div className="muted small">ZIP, up to {maxUploadMb >= 1024 ? `${Math.round(maxUploadMb / 1024)} GB` : `${maxUploadMb} MB`}. Nothing is imported until you’ve seen the preview.</div>
              </div>
              <Button variant="primary" icon="upload" onClick={() => input.current?.click()}>
                Choose file
              </Button>
            </>
          )}
          <input ref={input} type="file" accept=".zip,application/zip" hidden aria-label="Slack export file" onChange={(e) => pick(e.target.files?.[0])} />
        </div>
      )}

      {current && (current.status === 'pending_analysis' || current.status === 'analyzing') && (
        <>
          <p className="small">
            Checking <b>{current.filename}</b>…
          </p>
          <Progress job={current} />
          <div className="form-actions">
            <Button size="sm" variant="ghost" onClick={() => run(() => api.cancelDataioJob(wid, current.id))}>
              Cancel
            </Button>
          </div>
        </>
      )}

      {current?.status === 'ready' && current.preview && (
        <>
          <ImportPreviewView preview={current.preview} filename={current.filename} />
          {current.preview.totals.files > 0 && (
            <SettingRow title="Download files from Slack" description="Copies files whose links work without signing in to Slack. Otherwise files stay as links to Slack.">
              <Switch label="Download files from Slack" on={downloadFiles} onChange={setDownloadFiles} />
            </SettingRow>
          )}
          {current.preview.hasDirectMessages && (
            <SettingRow title="Include direct messages" description="Only the people in each conversation can read it in Huddle — admins can’t.">
              <Switch label="Include direct messages" on={includeDms} onChange={setIncludeDms} />
            </SettingRow>
          )}
          <div className="form-actions">
            <Button variant="ghost" onClick={() => run(async () => (await api.cancelDataioJob(wid, current.id), await api.deleteDataioJob(wid, current.id), remove(current.id)))}>
              Discard
            </Button>
            <Button variant="primary" icon="checkCircle" onClick={() => run(() => api.startImport(wid, current.id, { downloadFiles, includeDirectMessages: includeDms }))}>
              Import {current.preview.totals.messages.toLocaleString()} messages
            </Button>
          </div>
        </>
      )}

      {current && (current.status === 'queued' || current.status === 'running') && (
        <>
          <Progress job={current} />
          <div className="form-actions">
            <Button
              size="sm"
              variant="danger-ghost"
              onClick={async () => {
                if (await ask({ title: 'Stop the import?', body: 'What’s already imported stays. Uploading the same export again continues where it stopped.', confirmLabel: 'Stop import', danger: true }))
                  run(() => api.cancelDataioJob(wid, current.id));
              }}
            >
              Stop
            </Button>
          </div>
        </>
      )}

      {history.length > 0 && (
        <div className="dataio-history">
          <h4>Earlier imports</h4>
          {history.slice(0, 5).map((j) => (
            <ImportHistoryRow
              key={j.id}
              job={j}
              onRemove={async () => {
                await api.deleteDataioJob(wid, j.id).then(() => remove(j.id), (e) => toast(errMsg(e), 'error'));
              }}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function ImportPreviewView({ preview: p, filename }: { preview: ImportPreview; filename: string | null }) {
  const [showChannels, setShowChannels] = useState(false);
  const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—');
  const action: Record<string, string> = { create: 'New', merge: 'Into existing', rename: 'Renamed', existing: 'Imported before' };
  return (
    <div className="dataio-preview">
      <p className="small">
        <b>{filename}</b> · {fmt(p.from)} – {fmt(p.to)}
      </p>
      <div className="stat-row">
        <Stat label="Messages" value={p.totals.messages} />
        <Stat label="Channels" value={p.channels.filter((c) => c.kind === 'public' || c.kind === 'private').length} />
        <Stat label="People matched" value={p.users.matched} />
        <Stat label="Not in Huddle yet" value={p.users.placeholders} />
      </div>
      <p className="muted small">
        {[
          count(p.totals.threads, 'thread'),
          count(p.totals.replies, 'reply', 'replies'),
          count(p.totals.reactions, 'reaction'),
          count(p.totals.files, 'file'),
          count(p.totals.pins, 'pin'),
          p.users.bots ? count(p.users.bots, 'bot') : '',
          p.users.alreadyImported ? `${count(p.users.alreadyImported, 'person', 'people')} imported before` : '',
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {p.warnings.map((w) => (
        <div key={w} className="hint-box">
          <Icon name="info" size={16} />
          <span>{w}</span>
        </div>
      ))}
      {p.unmatched.length > 0 && (
        <details className="dataio-details">
          <summary>
            {p.users.placeholders} {p.users.placeholders === 1 ? 'person isn’t' : 'people aren’t'} in this workspace yet
          </summary>
          <p className="muted small">Their messages keep their names. When someone joins with the same confirmed email, the history becomes theirs — or merge it by hand after the import.</p>
          <ul className="dataio-list">
            {p.unmatched.map((u) => (
              <li key={u.slackId}>
                <Icon name="user" size={14} />
                <span className="grow">{u.name}</span>
                <span className="muted">{u.email ?? 'no email'}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <details className="dataio-details" open={showChannels} onToggle={(e) => setShowChannels((e.target as HTMLDetailsElement).open)}>
        <summary>Channels and conversations ({p.channels.length})</summary>
        <ul className="dataio-list">
          {p.channels.map((c) => (
            <li key={c.slackId}>
              <Icon name={c.kind === 'public' ? 'hash' : c.kind === 'private' ? 'lock' : 'message'} size={14} />
              <span className="grow">
                {c.kind === 'public' || c.kind === 'private' ? c.targetName : c.kind === 'dm' ? 'Direct message' : 'Group conversation'}
                {c.archived && <span className="muted"> · archived</span>}
                {c.action === 'rename' && <span className="muted"> (was #{c.name})</span>}
              </span>
              <span className="muted">{count(c.messages, 'message')}</span>
              <Tag tone={c.action === 'merge' || c.action === 'rename' ? 'warn' : undefined}>{action[c.action]}</Tag>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function ImportHistoryRow({ job, onRemove }: { job: DataioJob; onRemove: () => void }) {
  const r = job.report as ImportReport | null;
  return (
    <div className="dataio-row">
      <Icon name={job.status === 'done' ? 'checkCircle' : job.status === 'failed' ? 'warning' : 'clock'} size={16} />
      <div className="grow">
        <div>
          {job.filename ?? 'Slack export'} <span className="muted small">· {dataioStatusLabel(job.status)}</span>
        </div>
        <div className="muted small" title={fullLabel(job.createdAt)}>
          {relLabel(job.finishedAt ?? job.createdAt)}
          {job.createdByName ? ` by ${job.createdByName}` : ''}
          {r && job.status === 'done'
            ? ` · ${r.messages.imported.toLocaleString()} messages${r.messages.skipped ? ` (${r.messages.skipped.toLocaleString()} already here)` : ''}, ${r.channels.created} new channels${r.channels.merged ? `, ${r.channels.merged} merged` : ''}, ${r.users.placeholders} people to claim`
            : ''}
          {job.error ? ` · ${job.error}` : ''}
        </div>
      </div>
      <Button size="sm" variant="ghost" icon="trash" aria-label="Remove from list" onClick={onRemove} />
    </div>
  );
}

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value.toLocaleString()}</div>
    </div>
  );
}

// ---------------------------------------------------------------- imported people

function Placeholders() {
  const { wid, members, refreshMembers } = useWorkspace();
  const [list, setList] = useState<ImportedPlaceholder[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();
  const { jobs } = useDataioJobs(wid, 'slack_import');
  const doneCount = jobs?.filter((j) => j.status === 'done').length ?? 0;
  useEffect(() => {
    api.importedPlaceholders(wid).then((r) => setList(r.placeholders), (e) => setErr(errMsg(e)));
  }, [wid, doneCount]);
  const open = (list ?? []).filter((p) => !p.claimedAt && !p.isBot);
  const claimed = (list ?? []).filter((p) => p.claimedAt);
  const candidates = useMemo(() => members.filter((m) => !m.deactivated && !m.email.endsWith('.invalid') && !(list ?? []).some((p) => p.userId === m.userId)), [members, list]);
  if (!list || (!open.length && !claimed.length)) return null;
  return (
    <section className="card policy-group" aria-labelledby="ph-h">
      <h3 id="ph-h">Imported people</h3>
      <p className="muted small">
        People from Slack who weren’t in this workspace. Their history moves to them automatically when they join with the same confirmed email. You can also merge someone by hand, for example if
        they use a different address here.
      </p>
      {err && <div className="error-box">{err}</div>}
      <ul className="dataio-list">
        {open.map((p) => (
          <li key={p.userId}>
            <Icon name="user" size={14} />
            <span className="grow">
              {p.name} <span className="muted">· {p.email ?? 'no email'} · {p.messages.toLocaleString()} messages</span>
            </span>
            <select
              aria-label={`Merge ${p.name} into`}
              value=""
              onChange={async (e) => {
                const uid = e.target.value;
                if (!uid) return;
                try {
                  const r = await api.mergePlaceholder(wid, p.userId, uid);
                  setList(r.placeholders);
                  refreshMembers();
                  toast(`${p.name}’s history now belongs to ${candidates.find((c) => c.userId === uid)?.displayName}`, 'success');
                } catch (er) {
                  setErr(errMsg(er));
                }
              }}
            >
              <option value="">Merge into…</option>
              {candidates.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.displayName} ({m.email})
                </option>
              ))}
            </select>
          </li>
        ))}
      </ul>
      {claimed.length > 0 && <p className="muted small">{claimed.length} imported {claimed.length === 1 ? 'person has' : 'people have'} been matched to members.</p>}
    </section>
  );
}

// ---------------------------------------------------------------- export

/** harden (P0-15): workspace exports are owner-only; admins see the section with a note. */
function WorkspaceExport({ ttlDays }: { ttlDays: number }) {
  const { me } = useWorkspace();
  if (canExportWorkspace(me.role)) return <WorkspaceExportForm ttlDays={ttlDays} />;
  return (
    <section className="card policy-group" aria-labelledby="export-h">
      <div className="integration-head">
        <span className="integration-icon" aria-hidden>
          <Icon name="download" size={18} />
        </span>
        <h3 className="grow" id="export-h">
          Export the workspace
        </h3>
        <OwnerOnlyTag />
      </div>
      <p className="muted small">
        Only workspace owners can export workspace data (a ZIP in Slack’s export layout). Ask an owner if you need one. Everyone can still download their own data from Preferences → Your data.
      </p>
    </section>
  );
}

function WorkspaceExportForm({ ttlDays }: { ttlDays: number }) {
  const { wid, me, channels } = useWorkspace();
  const { jobs, upsert, remove } = useDataioJobs(wid, 'workspace_export');
  const toast = useToast();
  const owner = canExportDirectMessages(me.role);
  const [all, setAll] = useState<{ id: string; name: string; kind: string }[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [everything, setEverything] = useState(true);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [csv, setCsv] = useState(false);
  const [withFiles, setWithFiles] = useState(false);
  const [dms, setDms] = useState(false);
  const [filter, setFilter] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.adminChannels(wid).then(
      (r) => setAll(r.channels.filter((c) => c.kind === 'public' || c.kind === 'private').sort((a, b) => a.name.localeCompare(b.name))),
      () => setAll(channels.filter((c) => c.kind === 'public' || c.kind === 'private')),
    );
  }, [wid, channels]);
  const active = jobs?.find((j) => DATAIO_ACTIVE_STATUSES.includes(j.status));
  const shown = all.filter((c) => c.name.includes(filter.toLowerCase()));

  async function start() {
    setErr(null);
    setBusy(true);
    try {
      const r = await api.startWorkspaceExport(wid, {
        channelIds: everything ? [] : [...selected],
        from: from || null,
        to: to || null,
        includeCsv: csv,
        includeFiles: withFiles,
        includeDirectMessages: owner && dms,
      });
      upsert(r.job);
      toast('Export started. We’ll email you when it’s ready.', 'success');
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card policy-group" aria-labelledby="export-h">
      <div className="integration-head">
        <span className="integration-icon" aria-hidden>
          <Icon name="download" size={18} />
        </span>
        <h3 className="grow" id="export-h">
          Export the workspace
        </h3>
      </div>
      <p className="muted small">
        A ZIP in Slack’s export layout (JSON per channel and day), so it can be imported into Huddle or other tools. {owner ? 'As an owner you can include direct messages.' : 'Only owners can include direct messages.'} The download works for{' '}
        {ttlDays} days.
      </p>
      {err && <div className="error-box">{err}</div>}
      <SettingRow title="Channels" description={everything ? 'Every public and private channel.' : `${selected.size} selected`}>
        <Switch label="All channels" on={everything} onChange={setEverything} />
      </SettingRow>
      {!everything && (
        <div className="dataio-channel-pick">
          <input placeholder="Filter channels" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter channels" />
          <ul className="dataio-list scroll">
            {shown.map((c) => (
              <li key={c.id}>
                <label className="dataio-check">
                  <input
                    type="checkbox"
                    checked={selected.has(c.id)}
                    onChange={(e) =>
                      setSelected((s) => {
                        const n = new Set(s);
                        if (e.target.checked) n.add(c.id);
                        else n.delete(c.id);
                        return n;
                      })
                    }
                  />
                  <Icon name={c.kind === 'private' ? 'lock' : 'hash'} size={14} /> {c.name}
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}
      <SettingRow title="Dates" description="Leave empty for everything.">
        <div className="dataio-dates">
          <input type="date" aria-label="From" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          <span className="muted">to</span>
          <input type="date" aria-label="To" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </div>
      </SettingRow>
      <SettingRow title="CSV per channel" description="A spreadsheet-friendly copy next to the JSON.">
        <Switch label="CSV per channel" on={csv} onChange={setCsv} />
      </SettingRow>
      <SettingRow title="Include files" description="Uploaded files go into the archive. It can get large.">
        <Switch label="Include files" on={withFiles} onChange={setWithFiles} />
      </SettingRow>
      {owner && (
        <SettingRow title="Include direct messages" description="Owners only. Recorded in the audit log.">
          <Switch label="Include direct messages" on={dms} onChange={setDms} />
        </SettingRow>
      )}
      {active ? (
        <Progress job={active} />
      ) : (
        <div className="form-actions">
          <Button variant="primary" icon="download" disabled={busy || (!everything && selected.size === 0)} onClick={start}>
            {busy ? 'Starting…' : 'Start export'}
          </Button>
        </div>
      )}
      <ExportList jobs={(jobs ?? []).filter((j) => j !== active)} onRemove={remove} />
    </section>
  );
}

export function ExportList({ jobs, onRemove }: { jobs: DataioJob[]; onRemove: (id: string) => void }) {
  const { wid } = useWorkspace();
  const toast = useToast();
  if (!jobs.length) return null;
  return (
    <div className="dataio-history">
      <h4>Recent exports</h4>
      {jobs.slice(0, 6).map((j) => {
        const r = j.report as ExportReport | null;
        const expired = j.status === 'expired' || (j.expiresAt && Date.parse(j.expiresAt) < Date.now());
        return (
          <div key={j.id} className="dataio-row">
            <Icon name={j.status === 'done' && !expired ? 'archive' : j.status === 'failed' ? 'warning' : 'clock'} size={16} />
            <div className="grow">
              <div>
                {relLabel(j.createdAt)}
                {j.createdByName ? ` by ${j.createdByName}` : ''} <span className="muted small">· {expired ? 'Expired' : dataioStatusLabel(j.status)}</span>
              </div>
              <div className="muted small">
                {r ? `${r.messages.toLocaleString()} messages${r.channels ? ` · ${r.channels} channels` : ''}${r.files ? ` · ${r.files} files` : ''} · ${formatBytes(r.bytes)}` : ''}
                {j.exportOptions?.includeDirectMessages ? ' · with DMs' : ''}
                {j.status === 'done' && !expired && j.expiresAt ? ` · available until ${new Date(j.expiresAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}` : ''}
                {j.error ? ` · ${j.error}` : ''}
              </div>
            </div>
            {j.status === 'done' && !expired && (
              <Button size="sm" variant="primary" icon="download" onClick={() => downloadJob(wid, j.id).catch((e) => toast(errMsg(e), 'error'))}>
                Download
              </Button>
            )}
            <Button size="sm" variant="ghost" icon="trash" aria-label="Remove" onClick={() => api.deleteDataioJob(wid, j.id).then(() => onRemove(j.id), (e) => toast(errMsg(e), 'error'))} />
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- switches

function Integrations({ status }: { status: Status | null }) {
  const { wid, workspace, refreshWorkspace } = useWorkspace();
  const toast = useToast();
  const s = workspace.settings;
  const set = (patch: { emailToChannels?: boolean; channelFeeds?: boolean }) =>
    api
      .updateWorkspace(wid, { settings: patch })
      .then(() => refreshWorkspace())
      .then(() => toast('Saved', 'success'), (e) => toast(errMsg(e), 'error'));
  return (
    <section className="card policy-group">
      <h3>Bring content into channels</h3>
      <SettingRow
        title="RSS and Atom feeds"
        description={
          <>
            Members can post new items from a feed into a channel with <code>/feed subscribe &lt;url&gt;</code> or from channel details → Integrations.
          </>
        }
      >
        <Switch label="RSS and Atom feeds" on={s.channelFeeds} onChange={(v) => set({ channelFeeds: v })} />
      </SettingRow>
      <SettingRow
        title="Email into channels"
        description={
          status && !status.emailAvailable
            ? 'Inbound email isn’t set up on this server yet (see DEPLOY.md → Email into channels). You can switch this on now; addresses work once it is.'
            : `Admins can give a channel its own address${status?.inboundDomain ? ` at ${status.inboundDomain}` : ''}. Emails sent to it are posted by the Email app, showing who sent them.`
        }
      >
        <Switch label="Email into channels" on={s.emailToChannels} onChange={(v) => set({ emailToChannels: v })} />
      </SettingRow>
    </section>
  );
}

/** Audit log wording for dataio actions (spread into Admin → Audit log). */
export const DATAIO_AUDIT_LABELS: Record<string, string> = {
  'dataio.import.uploaded': 'uploaded a Slack export',
  'dataio.import.started': 'started a Slack import',
  'dataio.import.completed': 'finished a Slack import',
  'dataio.import.failed': 'had a Slack import fail',
  'dataio.import.canceled': 'stopped a Slack import',
  'dataio.placeholder.merged': 'merged imported history into a member',
  'dataio.export.requested': 'started a workspace export',
  'dataio.export.completed': 'finished a workspace export',
  'dataio.export.downloaded': 'downloaded a workspace export',
  'dataio.export.failed': 'had a workspace export fail',
  'dataio.export.canceled': 'canceled a workspace export',
  'dataio.personal_export.requested': 'asked for their personal data',
  'dataio.personal_export.completed': 'got their personal data archive',
  'dataio.personal_export.downloaded': 'downloaded their personal data',
  'dataio.channel.exported': 'exported a channel as CSV',
  'dataio.feed.added': 'added an RSS feed to a channel',
  'dataio.feed.removed': 'removed an RSS feed from a channel',
  'dataio.channel_email.created': 'created a channel email address',
  'dataio.channel_email.updated': 'changed a channel email address',
  'dataio.channel_email.removed': 'removed a channel email address',
};
