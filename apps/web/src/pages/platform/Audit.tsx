import { useEffect, useState } from 'react';
import { PLATFORM_ACTION_LABELS, type PlatformAuditEntry } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { fullLabel, relLabel } from '../../lib/time';
import { Button } from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { Empty } from '../../components/Empty';

/** One line of detail for an entry. Secrets are only ever recorded as "replaced"/"cleared". */
function describe(e: PlatformAuditEntry): string {
  const md = e.metadata as Record<string, any>;
  const bits: string[] = [];
  if (e.targetLabel) bits.push(e.targetLabel);
  if (md.reason) bits.push(`reason: ${md.reason}`);
  if (md.to && typeof md.to === 'string') bits.push(`→ ${md.to}`);
  if (typeof md.sessions === 'number') bits.push(`${md.sessions} session${md.sessions === 1 ? '' : 's'} ended`);
  if (md.ok === false) bits.push('failed');
  if (md.changed && typeof md.changed === 'object')
    for (const [k, v] of Object.entries(md.changed as Record<string, unknown>)) bits.push(`${k}: ${typeof v === 'object' && v ? (v as any).text ?? JSON.stringify(v) : String(v)}`);
  return bits.join(' · ');
}

export function PlatformAudit() {
  const [entries, setEntries] = useState<PlatformAuditEntry[] | null>(null);
  const [actions, setActions] = useState<string[]>([]);
  const [action, setAction] = useState('');
  const [actor, setActor] = useState('');
  const [target, setTarget] = useState('');
  const [more, setMore] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = async (before?: string) => {
    try {
      const r = await api.platformAudit({ action: action || undefined, actor: actor.trim() || undefined, q: target.trim() || undefined, before });
      setEntries((l) => [...(before ? l ?? [] : []), ...r.entries]);
      setActions(r.actions);
      setMore(r.entries.length === 100);
      setErr(null);
    } catch (e) {
      setErr(errMsg(e));
    }
  };
  useEffect(() => {
    const t = window.setTimeout(() => load(), 250);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action, actor, target]);

  return (
    <>
      <p className="muted">Every change made in this console, by whom and when. Kept for the life of the server.</p>
      <div className="toolbar">
        <span className="select">
          <select value={action} onChange={(e) => setAction(e.target.value)} aria-label="Filter by action">
            <option value="">All actions</option>
            {actions.map((a) => (
              <option key={a} value={a}>
                {PLATFORM_ACTION_LABELS[a] ?? a}
              </option>
            ))}
          </select>
        </span>
        <label className="input-with-icon">
          <Icon name="user" size={16} />
          <input placeholder="Who (name or email)" aria-label="Filter by who" value={actor} onChange={(e) => setActor(e.target.value)} />
        </label>
        <label className="input-with-icon">
          <Icon name="search" size={16} />
          <input placeholder="Workspace or account" aria-label="Filter by target" value={target} onChange={(e) => setTarget(e.target.value)} />
        </label>
      </div>
      {err && <div className="error-box">{err}</div>}
      {!entries ? (
        <p className="muted">Loading…</p>
      ) : entries.length === 0 ? (
        <Empty icon="scroll" title={action || actor || target ? 'Nothing matches' : 'No activity yet'} />
      ) : (
        <>
          <ul className="audit-list">
            {entries.map((e) => (
              <li key={e.id}>
                <span className="audit-time" title={fullLabel(e.createdAt)}>
                  {relLabel(e.createdAt)}
                </span>
                <span className="grow">
                  <b title={e.actorEmail ?? undefined}>{e.actorName ?? e.actorEmail ?? 'System'}</b> {PLATFORM_ACTION_LABELS[e.action] ?? e.action}
                  <span className="muted small"> {describe(e)}</span>
                </span>
                {e.ip && <span className="muted small mono">{e.ip}</span>}
              </li>
            ))}
          </ul>
          {more && (
            <Button onClick={() => load(entries[entries.length - 1]?.createdAt)}>
              Load more
            </Button>
          )}
        </>
      )}
    </>
  );
}
