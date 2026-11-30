import { useEffect, useRef, useState } from 'react';
import {
  actionsPolicy,
  canCloseIntent,
  canMarkDone,
  canSeeReceipts,
  formatWhen,
  INTENT_INFO,
  intentProgress,
  progressLabel,
  receiptLabel,
  type Message,
  type ReceiptDetail,
} from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { usePeople } from '../../state/people';
import { Avatar } from '../Avatar';
import { Modal } from '../Modal';
import { Icon } from '../ui/Icon';
import { Tabs } from '../ui/Tabs';
import { useToast } from '../ui/Toast';
import { invalidateSummary, useReceiptSummary, useReportSeen } from './receipts';

/** The small coloured FYI / Needs reply / Action needed label next to the time. */
export function IntentLabel({ m }: { m: Message }) {
  if (!m.intent) return null;
  const info = INTENT_INFO[m.intent.kind];
  const closed = !!m.intent.closedAt;
  return (
    <span className={`intent-label ${m.intent.kind} ${closed ? 'closed' : ''}`} title={closed ? `${info.label} (closed)` : info.hint}>
      {m.intent.kind === 'action' && <Icon name="flag" size={11} strokeWidth={2.4} />}
      {m.intent.kind === 'reply' && <Icon name="message" size={11} strokeWidth={2.4} />}
      {m.intent.kind === 'fyi' && <Icon name="info" size={11} strokeWidth={2.4} />}
      {info.label}
    </span>
  );
}

/** v2: the prominent header strip of a tagged message's card ("Action needed · due Friday"). */
export function IntentCardHead({ m }: { m: Message }) {
  if (!m.intent) return null;
  const info = INTENT_INFO[m.intent.kind];
  const closed = !!m.intent.closedAt;
  const p = intentProgress(m.intent);
  const overdue = !!m.intent.dueAt && !closed && !p.complete && new Date(m.intent.dueAt) < new Date();
  return (
    <div className={`intent-card-head ${m.intent.kind} ${closed ? 'closed' : ''}`} title={info.hint}>
      <Icon name={m.intent.kind === 'action' ? 'checkCircle' : m.intent.kind === 'reply' ? 'message' : 'info'} size={14} strokeWidth={2.4} />
      <span>
        {info.label}
        {m.intent.dueAt && !closed && <> · {overdue ? 'overdue' : `due ${dueLabel(m.intent.dueAt)}`}</>}
        {closed && ' · closed'}
      </span>
    </div>
  );
}

function dueLabel(iso: string) {
  return formatWhen(iso).replace(/^today at .*/, 'today').replace(/^tomorrow at .*/, 'tomorrow').replace(/ at .*$/, '');
}

/**
 * Progress for "Action needed" / "Needs reply": "2 of 3 done", who's outstanding, your own
 * Done checkbox, the due date, and Close / Reopen for the sender and admins.
 */
export function IntentPanel({ m, onChange, interactive }: { m: Message; onChange: (m: Message) => void; interactive: boolean }) {
  const { wid, me, memberMap } = useWorkspace();
  const { openProfile } = usePeople();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const intent = m.intent;
  if (!intent || intent.kind === 'fyi') return null;
  const p = intentProgress(intent);
  const mine = intent.targets.find((t) => t.userId === me.userId);
  const canTick = interactive && canMarkDone(me.userId, intent);
  const canClose = interactive && canCloseIntent(me.role, me.userId, m);
  const closed = !!intent.closedAt;
  const overdue = !!intent.dueAt && !closed && !p.complete && new Date(intent.dueAt) < new Date();
  const name = (id: string) => (id === me.userId ? 'you' : memberMap.get(id)?.displayName ?? 'someone');
  if (!intent.targets.length && !intent.dueAt && !canClose) return null;

  async function run(fn: () => Promise<{ message: Message }>) {
    setBusy(true);
    try {
      onChange((await fn()).message);
    } catch (e) {
      toast(errMsg(e), 'error');
    } finally {
      setBusy(false);
    }
  }

  const outstanding = p.outstanding.slice(0, 3).map(name).join(', ') + (p.outstanding.length > 3 ? ` and ${p.outstanding.length - 3} more` : '');
  return (
    <div className={`intent-panel ${intent.kind} ${closed ? 'closed' : ''}`} role="group" aria-label={INTENT_INFO[intent.kind].label}>
      {intent.targets.length > 0 && (
        <span className="intent-avatars" aria-hidden>
          {intent.targets.slice(0, 5).map((t) => (
            <button key={t.userId} type="button" tabIndex={-1} className={`intent-avatar ${t.doneAt ? 'done' : ''}`} onClick={() => openProfile(t.userId)}>
              <Avatar name={memberMap.get(t.userId)?.displayName ?? '?'} url={memberMap.get(t.userId)?.avatarUrl} id={t.userId} size={20} />
              {t.doneAt && (
                <span className="intent-avatar-check">
                  <Icon name="check" size={9} strokeWidth={3.4} />
                </span>
              )}
            </button>
          ))}
        </span>
      )}
      {intent.targets.length > 0 && (
        <span className="intent-progress">
          <b>{progressLabel(intent)}</b>
          {closed ? <span className="muted"> · closed</span> : p.complete ? <span className="ok"> · all done</span> : <span className="muted"> · waiting on {outstanding}</span>}
        </span>
      )}
      {intent.dueAt && (
        <span className={`intent-due ${overdue ? 'overdue' : ''}`} title={formatWhen(intent.dueAt)}>
          <Icon name="calendar" size={12} /> {overdue ? 'Overdue · ' : 'Due '}
          {dueLabel(intent.dueAt)}
        </span>
      )}
      <span className="grow" />
      {mine && intent.kind === 'action' && (
        <label className={`intent-done ${mine.doneAt ? 'on' : ''}`}>
          <input
            type="checkbox"
            checked={!!mine.doneAt}
            disabled={!canTick || busy}
            onChange={(e) => run(() => api.markActionDone(wid, m.id, e.target.checked))}
          />
          Done
        </label>
      )}
      {canClose && (
        <button type="button" className="btn sm ghost" disabled={busy} onClick={() => run(() => api.closeIntent(wid, m.id, !closed))}>
          {closed ? 'Reopen' : 'Close'}
        </button>
      )}
    </div>
  );
}

/**
 * Read receipts: recipients report that they saw the message; the sender and admins see
 * "Seen by N of M" and can open the list. Nothing shows on ordinary messages.
 */
export function ReceiptsLine({ m }: { m: Message }) {
  const { wid, me, workspace } = useWorkspace();
  const sentinel = useRef<HTMLSpanElement>(null);
  const on = !!m.receipts && actionsPolicy(workspace.settings).allowReadReceipts;
  const viewer = on && canSeeReceipts(me.role, me.userId, m, workspace.settings);
  useReportSeen(sentinel, wid, m.id, on && m.userId !== me.userId);
  const summary = useReceiptSummary(wid, m.id, viewer);
  const [open, setOpen] = useState(false);
  if (!on) return null;
  return (
    <>
      <span ref={sentinel} className="receipt-sentinel" aria-hidden />
      {viewer && summary ? (
        <button type="button" className="receipts-line" onClick={() => setOpen(true)} aria-haspopup="dialog">
          <Icon name="eye" size={13} /> {receiptLabel(summary)}
        </button>
      ) : !viewer ? (
        <span className="receipts-line passive" title="The sender asked for read receipts: they'll see that you've seen this">
          <Icon name="eye" size={13} /> Read receipt requested
        </span>
      ) : null}
      {open && <ReceiptsModal m={m} onClose={() => (invalidateSummary(m.id), setOpen(false))} />}
    </>
  );
}

function ReceiptsModal({ m, onClose }: { m: Message; onClose: () => void }) {
  const { wid, memberMap } = useWorkspace();
  const { openProfile } = usePeople();
  const [d, setD] = useState<ReceiptDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<'seen' | 'not'>('seen');
  useEffect(() => {
    api.receiptDetail(wid, m.id).then((r) => setD(r.receipts), (e) => setErr(errMsg(e)));
  }, [wid, m.id]);
  const rows = d ? (tab === 'seen' ? d.seenBy.map((s) => ({ id: s.userId, at: s.seenAt })) : d.notSeen.map((id) => ({ id, at: null as string | null }))) : [];
  return (
    <Modal title="Read receipts" subtitle={d ? receiptLabel(d) : undefined} onClose={onClose} size="sm">
      {err && <p className="form-error">{err}</p>}
      {!d && !err && <p className="muted">Loading…</p>}
      {d && (
        <>
          <Tabs<'seen' | 'not'>
            label="Read receipts"
            size="sm"
            value={tab}
            onChange={setTab}
            items={[
              { id: 'seen', label: 'Seen', count: d.seen },
              { id: 'not', label: 'Not seen yet', count: d.total - d.seen },
            ]}
          />
          {rows.length === 0 ? (
            <p className="muted receipts-empty">{tab === 'seen' ? 'Nobody has seen it yet.' : 'Everyone has seen it.'}</p>
          ) : (
            <ul className="receipts-list">
              {rows.map((r) => {
                const mem = memberMap.get(r.id);
                return (
                  <li key={r.id}>
                    <button type="button" className="receipts-person" onClick={() => openProfile(r.id)}>
                      <Avatar name={mem?.displayName ?? '?'} url={mem?.avatarUrl} id={r.id} size={24} />
                      <span className="grow">{mem?.displayName ?? 'Former member'}</span>
                      {r.at && <span className="muted">{formatWhen(r.at)}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="hint receipts-privacy">Only the sender and workspace admins can see this list.</p>
        </>
      )}
    </Modal>
  );
}
