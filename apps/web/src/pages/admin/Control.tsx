import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  describeChangeCount,
  describeRequest,
  extendGuestExpiry,
  formatBytes,
  GUEST_EXPIRY_PRESETS,
  guestExpiryLabel,
  guestExpirySoon,
  matchingPreset,
  POLICY_PRESETS,
  retentionLabel,
  channelRetentionLabel,
  type ApprovalRequest,
  type Channel,
  type ChannelRequestDetails,
  type DataSummary,
  type HealthFinding,
  type HealthReport,
  type InviteRequestDetails,
  type Member,
  type PolicyPreset,
  type SettingChange,
} from '@huddle/shared';
import { api, errMsg, tokenStore } from '../../lib/api';
import { relLabel, fullLabel } from '../../lib/time';
import { useWorkspace } from '../../state/workspace';
import { useSocketEvent } from '../../state/socket';
import { Avatar } from '../../components/Avatar';
import { Empty } from '../../components/Empty';
import { Modal } from '../../components/Modal';
import { Icon, type IconName } from '../../components/ui/Icon';
import { Badge, Tag } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Segmented } from '../../components/ui/Tabs';
import { useConfirm } from '../../components/ui/Confirm';
import { useToast } from '../../components/ui/Toast';
import { RetentionSelect, useRequestCount } from '../../components/ControlBits';

// ---------------------------------------------------------------- nav badge

export function RequestsNavBadge() {
  const n = useRequestCount();
  return <Badge count={n} label={`${n} pending requests`} />;
}

// ---------------------------------------------------------------- presets

const PRESET_ICONS: Record<string, IconName> = { simple: 'users', company: 'layers', client: 'globe' };

/** "Start from a preset": three cards, a diff preview, one atomic apply. */
export function PresetCard() {
  const { wid, workspace, refreshWorkspace } = useWorkspace();
  const toast = useToast();
  const [open, setOpen] = useState<PolicyPreset | null>(null);
  const current = matchingPreset(workspace.settings);
  return (
    <section className="card preset-card">
      <h3>Start from a preset</h3>
      <p className="muted small">Pick the setup closest to how you work, then fine-tune below. You’ll see exactly what changes before anything is applied.</p>
      <div className="preset-grid">
        {POLICY_PRESETS.map((p) => (
          <button key={p.id} type="button" className={`preset-tile ${current === p.id ? 'on' : ''}`} onClick={() => setOpen(p)} aria-label={`${p.name} preset`}>
            <span className="preset-icon" aria-hidden>
              <Icon name={PRESET_ICONS[p.id] ?? 'sliders'} size={18} />
            </span>
            <span className="preset-name">
              {p.name} {current === p.id && <Tag tone="accent">Current</Tag>}
            </span>
            <span className="preset-summary">{p.summary}</span>
          </button>
        ))}
      </div>
      {open && (
        <PresetPreview
          preset={open}
          onClose={() => setOpen(null)}
          onApplied={async (n) => {
            setOpen(null);
            await refreshWorkspace();
            toast(n ? `${open.name} applied — ${n} setting${n === 1 ? '' : 's'} changed` : 'Nothing to change', 'success');
          }}
          wid={wid}
        />
      )}
    </section>
  );
}

function PresetPreview({ preset, wid, onClose, onApplied }: { preset: PolicyPreset; wid: string; onClose: () => void; onApplied: (n: number) => void }) {
  const [changes, setChanges] = useState<SettingChange[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.previewPreset(wid, preset.id).then((r) => setChanges(r.changes), (e) => setErr(errMsg(e)));
  }, [wid, preset.id]);
  async function apply() {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.applyPreset(wid, preset.id);
      onApplied(r.changes.length);
    } catch (e) {
      setErr(errMsg(e));
      setBusy(false);
    }
  }
  return (
    <Modal
      title={`${preset.name} preset`}
      subtitle={preset.summary}
      onClose={onClose}
      footer={
        <div className="form-actions">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!changes || changes.length === 0 || busy} onClick={apply}>
            {busy ? 'Applying…' : 'Apply preset'}
          </Button>
        </div>
      }
    >
      {!changes && !err && <p className="muted">Checking your settings…</p>}
      {changes && (
        <>
          <p>
            <b>{describeChangeCount(changes.length)}</b>
            {changes.length > 0 && ':'}
          </p>
          {changes.length > 0 && (
            <ul className="diff-list">
              {changes.map((c) => (
                <li key={c.key}>
                  <span className="diff-label">{c.label}</span>
                  <span className="diff-values">
                    <span className="diff-from">{c.fromLabel}</span>
                    <Icon name="arrowRight" size={14} />
                    <b>{c.toLabel}</b>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {changes.length > 0 && <p className="muted small">Everything changes at once and is recorded in the audit log. Other settings stay as they are.</p>}
        </>
      )}
      {err && <div className="error-box">{err}</div>}
    </Modal>
  );
}

// ---------------------------------------------------------------- requests

export function RequestsAdmin() {
  const { wid, workspace, memberMap } = useWorkspace();
  const [filter, setFilter] = useState<'pending' | 'all'>('pending');
  const [list, setList] = useState<ApprovalRequest[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [denying, setDenying] = useState<ApprovalRequest | null>(null);
  const [channels, setChannels] = useState<Map<string, Channel>>(new Map());
  const toast = useToast();

  const load = useCallback(() => {
    api.listRequests(wid, { status: filter }).then((r) => setList(r.requests), (e) => setErr(errMsg(e)));
  }, [wid, filter]);
  useEffect(load, [load]);
  useEffect(() => {
    api
      .request<{ channels: Channel[] }>('GET', `/w/${wid}/admin/channels`)
      .then((r) => setChannels(new Map(r.channels.map((c) => [c.id, c]))))
      .catch(() => {});
  }, [wid]);
  useSocketEvent('request.updated', (p) => p.workspaceId === wid && load());

  async function approve(r: ApprovalRequest) {
    setErr(null);
    try {
      await api.approveRequest(wid, r.id);
      toast(`Approved: ${describeRequest(r)}`, 'success');
      load();
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  const approvalOn = [workspace.settings.whoCanCreatePublicChannels, workspace.settings.whoCanCreatePrivateChannels, workspace.settings.whoCanInvite].includes('everyone_with_approval');
  return (
    <>
      <p className="muted">
        When members aren’t allowed to create a channel or invite someone themselves, they can ask here instead. Approving does it for them; they hear back from Brokenbot either way.
      </p>
      {!approvalOn && (
        <div className="hint-box">
          <Icon name="info" size={16} />
          <span>
            Requests are off. Set “Who can create channels” or “Who can invite people” to <b>Everyone, with admin approval</b> in <Link to={`/w/${wid}/admin/policies`}>Policies</Link>.
          </span>
        </div>
      )}
      <div className="toolbar">
        <Segmented
          label="Show"
          value={filter}
          onChange={setFilter}
          items={[
            { id: 'pending', label: 'Waiting' },
            { id: 'all', label: 'All' },
          ]}
        />
      </div>
      {err && <div className="error-box">{err}</div>}
      {!list ? (
        <p className="muted">Loading…</p>
      ) : list.length === 0 ? (
        <Empty icon="checkCircle" title={filter === 'pending' ? 'Nothing waiting for you' : 'No requests yet'} />
      ) : (
        <ul className="request-list">
          {list.map((r) => {
            const who = memberMap.get(r.requesterId);
            const ch = r.kind === 'channel' ? (r.details as ChannelRequestDetails) : null;
            const inv = r.kind === 'invite' ? (r.details as InviteRequestDetails) : null;
            return (
              <li key={r.id} className="card request-item">
                <div className="request-head">
                  <Avatar name={r.requesterName ?? 'Someone'} url={who?.avatarUrl ?? null} id={r.requesterId} size={32} />
                  <div className="grow">
                    <div>
                      <b>{r.requesterName ?? 'Someone'}</b> wants to {describeRequest(r).replace(/^./, (c) => c.toLowerCase())}
                    </div>
                    <div className="muted small" title={fullLabel(r.createdAt)}>
                      {relLabel(r.createdAt)}
                    </div>
                  </div>
                  <StatusTag status={r.status} />
                </div>
                <dl className="request-facts">
                  {ch?.purpose && (
                    <>
                      <dt>Purpose</dt>
                      <dd>{ch.purpose}</dd>
                    </>
                  )}
                  {inv?.role === 'guest' && (
                    <>
                      <dt>Channels</dt>
                      <dd>{inv.channelIds.map((id) => `#${channels.get(id)?.name ?? 'unknown'}`).join(', ')}</dd>
                      <dt>Access</dt>
                      <dd>{inv.guestExpiresAt ? `Until ${new Date(inv.guestExpiresAt).toLocaleDateString()}` : 'No expiry'}</dd>
                    </>
                  )}
                  {r.reason && (
                    <>
                      <dt>Why</dt>
                      <dd>{r.reason}</dd>
                    </>
                  )}
                  {r.status !== 'pending' && r.status !== 'cancelled' && (
                    <>
                      <dt>{r.status === 'approved' ? 'Approved by' : 'Denied by'}</dt>
                      <dd>
                        {r.decidedByName ?? 'an admin'}
                        {r.decisionNote && <> — “{r.decisionNote}”</>}
                      </dd>
                    </>
                  )}
                </dl>
                {r.status === 'pending' && (
                  <div className="form-actions">
                    <Button variant="danger-ghost" size="sm" onClick={() => setDenying(r)}>
                      Deny…
                    </Button>
                    <Button variant="primary" size="sm" icon="check" onClick={() => approve(r)}>
                      Approve
                    </Button>
                  </div>
                )}
                {r.status === 'approved' && r.result?.channelId && (
                  <Link className="small" to={`/w/${wid}/c/${r.result.channelId}`}>
                    Open #{ch?.name}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {denying && (
        <DenyModal
          request={denying}
          onClose={() => setDenying(null)}
          onDone={() => {
            setDenying(null);
            load();
          }}
        />
      )}
    </>
  );
}

function StatusTag({ status }: { status: ApprovalRequest['status'] }) {
  if (status === 'pending') return <Tag tone="warn">Waiting</Tag>;
  if (status === 'approved') return <Tag tone="accent">Approved</Tag>;
  if (status === 'denied') return <Tag tone="danger">Denied</Tag>;
  return <Tag>Withdrawn</Tag>;
}

function DenyModal({ request, onClose, onDone }: { request: ApprovalRequest; onClose: () => void; onDone: () => void }) {
  const { wid } = useWorkspace();
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="Deny request" subtitle={describeRequest(request)} onClose={onClose} size="sm">
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await api.denyRequest(wid, request.id, { note });
            onDone();
          } catch (x) {
            setErr(errMsg(x));
            setBusy(false);
          }
        }}
      >
        <label>
          Note to {request.requesterName ?? 'them'} <span className="hint">(optional)</span>
          <textarea autoFocus rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Let’s use #design for this instead" />
        </label>
        <p className="hint">Brokenbot sends them your note.</p>
        {err && <div className="error-box">{err}</div>}
        <div className="form-actions">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="danger" disabled={busy}>
            Deny request
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- health

export function HealthPanel() {
  const { wid, refreshMembers, refreshChannels } = useWorkspace();
  const ask = useConfirm();
  const toast = useToast();
  const [report, setReport] = useState<HealthReport | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    api.healthCheck(wid).then((r) => setReport(r.report), (e) => setErr(errMsg(e)));
  }, [wid]);
  useEffect(load, [load]);

  async function fix(f: HealthFinding) {
    if (!f.fix) return;
    if (!(await ask({ title: `${f.fix.label}?`, body: f.fix.confirm, confirmLabel: f.fix.label, danger: f.fix.action !== 'set_guest_expiry' }))) return;
    setBusy(f.id);
    setErr(null);
    try {
      const r = await api.fixHealth(wid, f.fix.action);
      setReport(r.report);
      toast(`Done — ${r.fixed} updated`, 'success');
      refreshMembers().catch(() => {});
      refreshChannels().catch(() => {});
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card health-card" aria-labelledby="health-title">
      <div className="spread-row">
        <div>
          <h3 id="health-title">Health</h3>
          {report && (
            <p className="muted small">
              {report.findings.length === 0 ? 'Everything looks good.' : `${report.passed} of ${report.total} checks look good.`} Checked {relLabel(report.checkedAt)}.
            </p>
          )}
        </div>
        <Button size="sm" variant="ghost" icon="refresh" onClick={load}>
          Check again
        </Button>
      </div>
      {err && <div className="error-box">{err}</div>}
      {!report && !err && <p className="muted">Checking…</p>}
      {report && report.findings.length === 0 && (
        <div className="ok-box">
          <Icon name="checkCircle" size={16} /> No problems found.
        </div>
      )}
      {report && report.findings.length > 0 && (
        <ul className="health-list">
          {report.findings.map((f) => (
            <li key={f.id} className={`health-item ${f.severity}`}>
              <span className="health-icon" aria-hidden>
                <Icon name={f.severity === 'warning' ? 'warning' : 'info'} size={16} />
              </span>
              <div className="grow">
                <div className="health-title">{f.title}</div>
                <div className="hint">{f.detail}</div>
                {f.items.length > 0 && f.id !== 'single_owner' && (
                  <div className="health-items small muted">
                    {f.items.slice(0, 6).map((i) => i.label).join(', ')}
                    {f.count > 6 && ` and ${f.count - 6} more`}
                  </div>
                )}
              </div>
              <div className="health-actions">
                {f.link && (
                  <Link className="btn sm ghost" to={`/w/${wid}/admin/${f.link.tab}`}>
                    {f.link.label}
                  </Link>
                )}
                {f.fix && (
                  <Button size="sm" disabled={busy === f.id} onClick={() => fix(f)}>
                    {f.fix.label}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- members: guest expiry

/** Members table cell: a guest's expiry, with quick ways to extend or remove it. */
export function GuestExpiryCell({ member, onChanged, onError }: { member: Member; onChanged: () => void; onError: (e: string) => void }) {
  const { wid } = useWorkspace();
  if (member.role !== 'guest') return <span className="muted small">—</span>;
  const exp = member.guestExpiresAt ?? null;
  const expired = !!exp && new Date(exp).getTime() <= Date.now();
  async function set(v: string | null) {
    try {
      await api.setGuestExpiry(wid, member.userId, v);
      onChanged();
    } catch (e) {
      onError(errMsg(e));
    }
  }
  return (
    <div className="guest-expiry-cell">
      <span title={exp ? fullLabel(exp) : undefined}>
        {exp ? <Tag tone={expired ? 'danger' : guestExpirySoon(exp) ? 'warn' : undefined}>{guestExpiryLabel(exp)}</Tag> : <span className="muted small">No expiry</span>}
      </span>
      <select
        className="sm"
        aria-label={`Change access for ${member.displayName}`}
        value=""
        onChange={(e) => {
          const v = e.target.value;
          if (v === 'none') set(null);
          else if (v) set(extendGuestExpiry(exp, Number(v)));
        }}
      >
        <option value="">{expired ? 'Extend…' : 'Change…'}</option>
        {GUEST_EXPIRY_PRESETS.map((d) => (
          <option key={d} value={String(d)}>
            {exp && !expired ? `Extend by ${d} days` : `Give ${d} days`}
          </option>
        ))}
        {exp && <option value="none">Remove expiry</option>}
      </select>
    </div>
  );
}

// ---------------------------------------------------------------- channels: retention

export function ChannelRetentionCell({ channel, onChanged, onError }: { channel: Channel; onChanged: () => void; onError: (e: string) => void }) {
  const { wid, workspace, me } = useWorkspace();
  return (
    <RetentionSelect
      disabled={me.role !== 'owner'} // harden: retention is owner-only
      label={me.role === 'owner' ? `Keep messages in ${channel.name}` : `Keep messages in ${channel.name} (owners only)`}
      value={channel.retentionDays}
      workspaceDays={workspace.settings.messageRetentionDays}
      onChange={async (v) => {
        try {
          await api.setChannelRetention(wid, channel.id, v);
          onChanged();
        } catch (e) {
          onError(errMsg(e));
        }
      }}
    />
  );
}

// ---------------------------------------------------------------- your data

export function DataPage() {
  const ask = useConfirm();
  const { wid, me, workspace } = useWorkspace();
  const nav = useNavigate();
  const [summary, setSummary] = useState<DataSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.dataSummary(wid).then((r) => setSummary(r.summary), (e) => setErr(errMsg(e)));
  }, [wid]);

  async function download() {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch(api.exportUrl(wid), { headers: { Authorization: `Bearer ${tokenStore.get()}` } });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message ?? res.statusText);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${workspace.slug}-export.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const ws = summary?.retention.workspaceDays ?? workspace.settings.messageRetentionDays;
  return (
    <>
      <section className="card data-hero">
        <span className="data-hero-icon" aria-hidden>
          <Icon name="shield" size={20} />
        </span>
        <div>
          <h3>Your data stays on your server</h3>
          <p>
            {workspace.name} runs on a self-hosted Broken server. Messages, files and member details are stored only in your own database and on your own disk. Nothing is sent to Broken;
            the only things that leave your server are the emails and push notifications you set up.
          </p>
        </div>
      </section>

      {err && <div className="error-box">{err}</div>}

      <section className="card">
        <h3>Where it lives</h3>
        {!summary ? (
          <p className="muted">Loading…</p>
        ) : (
          <dl className="data-facts">
            <dt>Messages & members</dt>
            <dd>
              {summary.database.engine} database <code>{summary.database.name}</code> on <code>{summary.database.host}</code>
            </dd>
            <dt>Files</dt>
            <dd>
              {summary.files.storage}, in <code>{summary.files.location}</code>
            </dd>
            <dt>Size</dt>
            <dd>
              {summary.counts.messages.toLocaleString()} messages · {summary.files.count.toLocaleString()} files ({formatBytes(summary.files.bytes)}) · {summary.counts.channels} channels ·{' '}
              {summary.counts.members} members
            </dd>
            {summary.oldestMessageAt && (
              <>
                <dt>Oldest message</dt>
                <dd>{new Date(summary.oldestMessageAt).toLocaleDateString(undefined, { dateStyle: 'long' })}</dd>
              </>
            )}
          </dl>
        )}
      </section>

      <section className="card">
        <h3>How long it’s kept</h3>
        <p>
          Messages are kept <b>{ws === null ? 'forever' : `for ${retentionLabel(ws).toLowerCase()}`}</b> unless a channel says otherwise. Older messages and their files are deleted every hour.
        </p>
        {summary && summary.retention.overrides.length > 0 && (
          <ul className="data-overrides">
            {summary.retention.overrides.map((o) => (
              <li key={o.channelId}>
                <Icon name={o.kind === 'private' ? 'lock' : 'hash'} size={14} /> {o.name}
                <span className="muted"> — {channelRetentionLabel(o.retentionDays, ws)}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="row-gap">
          <Link className="btn sm" to={`/w/${wid}/admin/policies`}>
            Change workspace retention
          </Link>
          <Link className="btn sm ghost" to={`/w/${wid}/admin/channels`}>
            Per-channel retention
          </Link>
        </div>
      </section>

      <section className="card">
        <h3>Export everything</h3>
        <p>
          Download a JSON file with members, channels and message history, including direct messages.{' '}
          {me.role !== 'owner' && <b>Only workspace owners can export workspace data.</b>}
        </p>
        <div className="row-gap">
          {me.role === 'owner' && (
            <Button variant="primary" icon="download" onClick={download} disabled={busy}>
              {busy ? 'Preparing…' : 'Download export'}
            </Button>
          )}
          <Link className="btn" to={`/w/${wid}/admin/dataio`}>
            {me.role === 'owner' ? 'ZIP export, Slack import…' : 'Slack import…'}
          </Link>
        </div>
      </section>

      {me.role === 'owner' && (
        <section className="card danger-card">
          <h3>Delete workspace</h3>
          <p>Permanently deletes every channel, message and file from your server. This cannot be undone. Consider exporting first.</p>
          <Button
            variant="danger"
            icon="trash"
            onClick={async () => {
              const ok = await ask({
                title: `Delete ${workspace.name}?`,
                body: 'Every channel, message and file is permanently deleted. This cannot be undone.',
                typeToConfirm: workspace.name,
                confirmLabel: 'Delete workspace',
                danger: true,
              });
              if (!ok) return;
              try {
                await api.deleteWorkspace(wid);
                nav('/workspaces');
              } catch (e) {
                setErr(errMsg(e));
              }
            }}
          >
            Delete {workspace.name}
          </Button>
        </section>
      )}
    </>
  );
}
