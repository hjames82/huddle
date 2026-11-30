import { useEffect, useMemo, useState } from 'react';
import {
  LEGAL_HOLD_EVENT_LABELS,
  legalHoldProblem,
  type AuditExportFormat,
  type Channel,
  type LegalHold,
  type LegalHoldInput,
  type LegalHoldItem,
  type StorageUsage,
} from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { fullLabel, relLabel } from '../../lib/time';
import { useWorkspace } from '../../state/workspace';
import { Button } from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { Tag } from '../../components/ui/Badge';
import { useConfirm } from '../../components/ui/Confirm';
import { useToast } from '../../components/ui/Toast';
import { Modal } from '../../components/Modal';
import { Empty } from '../../components/Empty';
import { StorageMeter } from '../../components/StorageMeter';

/** scale: audit log labels for the compliance features. */
export const SCALE_AUDIT_LABELS: Record<string, string> = {
  'audit_log.exported': 'exported the audit log',
  'legal_hold.created': 'placed a legal hold',
  'legal_hold.updated': 'widened a legal hold',
  'legal_hold.released': 'released a legal hold',
  'legal_hold.exported': 'exported a legal hold',
};

function saveBlob(blob: Blob, filename: string) {
  const href = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

// ---------------------------------------------------------------- storage (Overview)

export function StorageUsagePanel() {
  const { wid } = useWorkspace();
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  useEffect(() => {
    api.storageUsage(wid).then((r) => setUsage(r.usage), () => {});
  }, [wid]);
  if (!usage) return null;
  return (
    <section className="card storage-card">
      <h3>File storage</h3>
      <StorageMeter usage={usage} />
      <p className="muted small">
        Files and custom emoji shared in this workspace.{' '}
        {usage.quotaBytes ? 'When the limit is reached, new uploads are refused until files are deleted or the server admin raises it.' : 'This server sets no limit for this workspace.'}
      </p>
    </section>
  );
}

// ---------------------------------------------------------------- audit export (owners)

export function AuditExportBar() {
  const { wid, me, workspace } = useWorkspace();
  const toast = useToast();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState<AuditExportFormat | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (me.role !== 'owner') return null;
  async function run(format: AuditExportFormat) {
    if (from && to && from > to) return setErr('The start date must be before the end date');
    setBusy(format);
    setErr(null);
    try {
      const blob = await api.auditLogExport(wid, { format, from: from || undefined, to: to || undefined });
      saveBlob(blob, `${workspace.slug}-audit-log${from ? `-from-${from}` : ''}${to ? `-to-${to}` : ''}.${format}`);
      toast('Audit log exported', 'success');
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(null);
    }
  }
  return (
    <section className="card audit-export" aria-label="Export the audit log">
      <div className="audit-export-row">
        <div className="grow">
          <b>Export</b>
          <span className="muted small"> CSV for spreadsheets, JSON for SIEM tools. Leave the dates empty for everything. Exports are recorded here.</span>
        </div>
        <label className="date-field">
          <span className="muted small">From</span>
          <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
        </label>
        <label className="date-field">
          <span className="muted small">To</span>
          <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
        </label>
        <Button size="sm" icon="download" disabled={!!busy} onClick={() => run('csv')}>
          {busy === 'csv' ? 'Exporting…' : 'CSV'}
        </Button>
        <Button size="sm" icon="download" disabled={!!busy} onClick={() => run('json')}>
          {busy === 'json' ? 'Exporting…' : 'JSON'}
        </Button>
      </div>
      {err && <div className="error-box">{err}</div>}
      <p className="muted small">
        Apps and SIEM tools can also read the log with an API token that has the <code>auditlogs:read</code> permission (only owners can grant it): <code>GET /api/v1/audit.logs</code>.
      </p>
    </section>
  );
}

// ---------------------------------------------------------------- legal holds (owners)

export function LegalHoldsAdmin() {
  const { wid, me } = useWorkspace();
  const ask = useConfirm();
  const toast = useToast();
  const [holds, setHolds] = useState<LegalHold[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<LegalHold | 'new' | null>(null);
  const [viewing, setViewing] = useState<LegalHold | null>(null);
  const owner = me.role === 'owner';
  const reload = () =>
    api.legalHolds(wid).then(
      (r) => setHolds(r.holds),
      (e) => setErr(errMsg(e)),
    );
  useEffect(() => {
    if (owner) reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wid, owner]);

  if (!owner)
    return (
      <p className="hint-box owner-only-note">
        <Icon name="lock" size={14} />
        <span>Only workspace owners can place, view and release legal holds.</span>
      </p>
    );
  if (err) return <div className="error-box">{err}</div>;
  if (!holds) return <p className="muted">Loading…</p>;
  const active = holds.filter((h) => !h.releasedAt);
  const released = holds.filter((h) => h.releasedAt);
  return (
    <>
      <p className="muted">
        A legal hold preserves what the people and channels you name have posted. While it’s on, retention skips their messages, and edits and deletions keep an unchangeable copy of the earlier
        version (with its files). People aren’t told. Release the hold when the matter is closed.
      </p>
      <div className="row-actions">
        <Button variant="primary" icon="plus" onClick={() => setEditing('new')}>
          Place a hold
        </Button>
      </div>
      {holds.length === 0 && <Empty icon="lock" title="No legal holds">Holds you place show up here.</Empty>}
      {active.length > 0 && <h3 className="section-title">Active ({active.length})</h3>}
      <ul className="hold-list">
        {active.map((h) => (
          <HoldRow
            key={h.id}
            h={h}
            onView={() => setViewing(h)}
            onEdit={() => setEditing(h)}
            onExport={async () => {
              try {
                saveBlob(await api.legalHoldExport(wid, h.id), `legal-hold-${h.name.replace(/[^\w.-]+/g, '-')}.json`);
              } catch (e) {
                toast(errMsg(e), 'error');
              }
            }}
            onRelease={async () => {
              if (
                !(await ask({
                  title: `Release “${h.name}”?`,
                  body: 'Retention and deletions apply again to this content, and preserved copies no other hold covers are deleted. This can’t be undone.',
                  confirmLabel: 'Release hold',
                  danger: true,
                  typeToConfirm: h.name,
                }))
              )
                return;
              try {
                const r = await api.releaseLegalHold(wid, h.id);
                toast(`Hold released · ${r.removedCopies} preserved ${r.removedCopies === 1 ? 'copy' : 'copies'} removed`, 'success');
                reload();
              } catch (e) {
                toast(errMsg(e), 'error');
              }
            }}
          />
        ))}
      </ul>
      {released.length > 0 && (
        <>
          <h3 className="section-title">Released</h3>
          <ul className="hold-list released">
            {released.map((h) => (
              <HoldRow key={h.id} h={h} onView={() => setViewing(h)} />
            ))}
          </ul>
        </>
      )}
      {editing && (
        <HoldEditor
          hold={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
      {viewing && <HoldItems hold={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

function HoldRow({ h, onView, onEdit, onExport, onRelease }: { h: LegalHold; onView: () => void; onEdit?: () => void; onExport?: () => void; onRelease?: () => void }) {
  const { memberMap, channels } = useWorkspace();
  const [all, setAll] = useState<Channel[]>([]);
  const { wid } = useWorkspace();
  useEffect(() => {
    if (h.channelIds.some((id) => !channels.some((c) => c.id === id))) api.adminChannels(wid).then((r) => setAll(r.channels), () => {});
  }, [h.channelIds, channels, wid]);
  const chName = (id: string) => (channels.find((c) => c.id === id) ?? all.find((c) => c.id === id))?.name ?? 'a channel';
  const window = h.startsAt || h.endsAt ? `${h.startsAt ? new Date(h.startsAt).toLocaleDateString() : 'the beginning'} – ${h.endsAt ? new Date(h.endsAt).toLocaleDateString() : 'ongoing'}` : 'All dates';
  return (
    <li className="card hold-row">
      <div className="hold-head">
        <Icon name="lock" size={16} />
        <b className="grow">{h.name}</b>
        {h.releasedAt ? <Tag>Released {relLabel(h.releasedAt)}</Tag> : <Tag tone="warn">Active</Tag>}
      </div>
      {h.description && <p className="hold-desc">{h.description}</p>}
      <div className="hold-scope">
        {h.userIds.map((u) => (
          <span key={u} className="hold-chip">
            <Icon name="user" size={12} /> {memberMap.get(u)?.displayName ?? 'Former member'}
          </span>
        ))}
        {h.channelIds.map((c) => (
          <span key={c} className="hold-chip">
            <Icon name="hash" size={12} /> {chName(c)}
          </span>
        ))}
      </div>
      <div className="hold-meta muted small">
        <span>{window}</span>
        <span>
          {h.preservedCount} preserved {h.preservedCount === 1 ? 'copy' : 'copies'}
        </span>
        <span title={fullLabel(h.createdAt)}>
          Placed {relLabel(h.createdAt)}
          {h.createdByName ? ` by ${h.createdByName}` : ''}
        </span>
      </div>
      <div className="hold-actions">
        <Button size="sm" icon="eye" onClick={onView}>
          Preserved copies
        </Button>
        {onExport && (
          <Button size="sm" icon="download" onClick={onExport}>
            Export JSON
          </Button>
        )}
        {onEdit && (
          <Button size="sm" icon="userPlus" onClick={onEdit}>
            Add people or channels
          </Button>
        )}
        {onRelease && (
          <Button size="sm" variant="danger-ghost" onClick={onRelease}>
            Release
          </Button>
        )}
      </div>
    </li>
  );
}

function HoldEditor({ hold, onClose, onSaved }: { hold: LegalHold | null; onClose: () => void; onSaved: () => void }) {
  const { wid, members } = useWorkspace();
  const toast = useToast();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [name, setName] = useState(hold?.name ?? '');
  const [description, setDescription] = useState(hold?.description ?? '');
  const [users, setUsers] = useState<Set<string>>(new Set(hold?.userIds ?? []));
  const [chans, setChans] = useState<Set<string>>(new Set(hold?.channelIds ?? []));
  const [from, setFrom] = useState(hold?.startsAt?.slice(0, 10) ?? '');
  const [to, setTo] = useState(hold?.endsAt?.slice(0, 10) ?? '');
  const [filter, setFilter] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.adminChannels(wid).then((r) => setChannels(r.channels.filter((c) => c.kind === 'public' || c.kind === 'private')), () => {});
  }, [wid]);
  const locked = (set: string[] | undefined, id: string) => !!set?.includes(id); // a hold can only be widened
  const f = filter.trim().toLowerCase();
  const people = useMemo(() => members.filter((m) => !m.isBot && (!f || m.displayName.toLowerCase().includes(f) || m.email?.toLowerCase().includes(f))), [members, f]);
  const rooms = useMemo(() => channels.filter((c) => !f || c.name.toLowerCase().includes(f)), [channels, f]);
  const toggle = (set: Set<string>, id: string, setter: (s: Set<string>) => void) => {
    const n = new Set(set);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setter(n);
  };
  async function submit() {
    const body: LegalHoldInput = {
      name: name.trim(),
      description: description.trim(),
      userIds: [...users],
      channelIds: [...chans],
      startsAt: from ? new Date(`${from}T00:00:00`).toISOString() : null,
      endsAt: to ? new Date(`${to}T23:59:59.999`).toISOString() : null,
    };
    const problem = legalHoldProblem(body);
    if (problem) return setErr(problem);
    setBusy(true);
    setErr(null);
    try {
      if (hold) await api.updateLegalHold(wid, hold.id, { name: body.name, description: body.description, userIds: body.userIds, channelIds: body.channelIds, ...(hold.startsAt || from ? { startsAt: body.startsAt } : {}), ...(hold.endsAt || to ? { endsAt: body.endsAt } : {}) });
      else await api.createLegalHold(wid, body);
      toast(hold ? 'Hold updated' : 'Legal hold placed', 'success');
      onSaved();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={hold ? `Widen “${hold.name}”` : 'Place a legal hold'}
      subtitle={hold ? 'People, channels and dates can be added, not removed. To narrow a hold, place a new one and release this one.' : 'Everything the people post (anywhere) and everything in the channels is preserved.'}
      onClose={onClose}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy} onClick={submit}>
            {busy ? 'Saving…' : hold ? 'Save' : 'Place hold'}
          </Button>
        </>
      }
    >
      <div className="hold-form">
        <label className="field">
          <span className="field-label">Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Matter 2026-14" autoFocus maxLength={120} />
        </label>
        <label className="field">
          <span className="field-label">Notes (only owners see these)</span>
          <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={2000} />
        </label>
        <div className="hold-dates">
          <label className="field">
            <span className="field-label">Content from (optional)</span>
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">Content until (optional)</span>
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
        <input className="hold-filter" placeholder="Filter people and channels" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter people and channels" />
        <div className="hold-pickers">
          <fieldset>
            <legend>People ({users.size})</legend>
            <ul className="pick-list">
              {people.map((m) => (
                <li key={m.userId}>
                  <label>
                    <input type="checkbox" checked={users.has(m.userId)} disabled={locked(hold?.userIds, m.userId)} onChange={() => toggle(users, m.userId, setUsers)} />
                    <span className="grow">{m.displayName}</span>
                    <span className="muted small">{m.email}</span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
          <fieldset>
            <legend>Channels ({chans.size})</legend>
            <ul className="pick-list">
              {rooms.map((c) => (
                <li key={c.id}>
                  <label>
                    <input type="checkbox" checked={chans.has(c.id)} disabled={locked(hold?.channelIds, c.id)} onChange={() => toggle(chans, c.id, setChans)} />
                    <Icon name={c.kind === 'private' ? 'lock' : 'hash'} size={13} />
                    <span className="grow">{c.name}</span>
                    {c.isArchived && <Tag>Archived</Tag>}
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        </div>
        {err && <div className="error-box">{err}</div>}
      </div>
    </Modal>
  );
}

function HoldItems({ hold, onClose }: { hold: LegalHold; onClose: () => void }) {
  const { wid, memberMap, channels } = useWorkspace();
  const [items, setItems] = useState<LegalHoldItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = async (c: string | null) => {
    try {
      const r = await api.legalHoldItems(wid, hold.id, { cursor: c, limit: 30 });
      setItems((l) => [...(c ? l ?? [] : []), ...r.items]);
      setCursor(r.nextCursor);
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  useEffect(() => {
    load(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hold.id]);
  return (
    <Modal title={`Preserved copies · ${hold.name}`} subtitle="Earlier versions of edited messages and deleted messages and files. They can’t be changed." onClose={onClose} size="lg">
      {err && <div className="error-box">{err}</div>}
      {!items ? (
        <p className="muted">Loading…</p>
      ) : items.length === 0 ? (
        <Empty icon="lock" title="Nothing preserved yet">Copies appear here when held content is edited or deleted.</Empty>
      ) : (
        <ul className="hold-items">
          {items.map((i) => (
            <li key={i.id}>
              <div className="hold-item-head small">
                <Tag tone={i.event === 'deleted' || i.event === 'file_deleted' ? 'danger' : undefined}>{LEGAL_HOLD_EVENT_LABELS[i.event]}</Tag>
                <b>{(i.userId && memberMap.get(i.userId)?.displayName) || 'Former member'}</b>
                <span className="muted">in #{channels.find((c) => c.id === i.channelId)?.name ?? 'channel'}</span>
                <span className="muted grow" title={fullLabel(i.capturedAt)}>
                  · posted {new Date(i.messageCreatedAt).toLocaleString()} · captured {relLabel(i.capturedAt)}
                </span>
              </div>
              <pre className="hold-body">{i.body || <span className="muted">(no text)</span>}</pre>
              {i.attachments.length > 0 && (
                <div className="muted small">
                  <Icon name="paperclip" size={12} /> {i.attachments.map((a) => a.filename).join(', ')}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {cursor && (
        <Button size="sm" onClick={() => load(cursor)}>
          Load more
        </Button>
      )}
    </Modal>
  );
}
