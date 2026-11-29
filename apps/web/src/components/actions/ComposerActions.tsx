import { useMemo, useRef, useState, type ReactNode } from 'react';
import {
  actionsPolicy,
  defaultIntentTargets,
  deliveryPlan,
  deliveryPrompt,
  deliveryRecipientIds,
  extractMentions,
  INTENT_INFO,
  INTENT_KINDS,
  localTimeZone,
  parseIntentShortcut,
  receiptsAutomatic,
  type IntentKind,
  type MessageMetaInput,
} from '@huddle/shared';
import { useWorkspace } from '../../state/workspace';
import { Avatar } from '../Avatar';
import { Modal } from '../Modal';
import { Icon } from '../ui/Icon';
import { MenuPopup, type MenuEntry } from '../ui/Menu';

/** The end of the working day (17:00) on the chosen date, in the sender's zone. */
function dueIso(date: string): string | null {
  if (!date) return null;
  const d = new Date(`${date}T17:00:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Composer support for intent tags, assignees, due dates, read receipts and respectful
 * delivery. The Composer renders `button` in its bar, `chip` above the text and `delivery`
 * above the box, and asks `finalize` for the body + meta when sending.
 */
export function useComposerActions({ channelId, enabled, encode, text }: { channelId: string; enabled: boolean; encode: () => string; text: string }) {
  const { me, members, memberMap, channels, workspace } = useWorkspace();
  const channel = channels.find((c) => c.id === channelId);
  const policy = actionsPolicy(workspace.settings);
  const [intent, setIntent] = useState<IntentKind | null>(null);
  const [assignees, setAssignees] = useState<string[] | null>(null);
  const [due, setDue] = useState('');
  const [receipts, setReceipts] = useState<boolean | undefined>(undefined);
  const [menu, setMenu] = useState(false);
  const [picking, setPicking] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const btn = useRef<HTMLButtonElement>(null);

  // Encoded only to read mentions; cheap enough to do per keystroke.
  const body = useMemo(() => (enabled && text.trim() ? encode() : ''), [enabled, text, encode]);
  const shortcut = parseIntentShortcut(body);
  const kind = intent ?? shortcut?.intent ?? null;
  const autoReceipts = !!channel && receiptsAutomatic(me.role, channel, body, workspace.settings);
  const receiptsOn = policy.allowReadReceipts && (receipts ?? autoReceipts);
  const defaultTargets = defaultIntentTargets(me.userId, extractMentions(body), { kind: channel?.kind ?? 'public', memberIds: channel?.memberIds });
  const targets = kind === 'action' && assignees ? assignees : kind && kind !== 'fyi' ? defaultTargets : [];

  function reset() {
    setIntent(null);
    setAssignees(null);
    setDue('');
    setReceipts(undefined);
    setDismissed(null);
  }

  /** The body to send (a leading /fyi, /action… removed) and the meta to send with it. */
  function finalize(raw: string): { body: string; meta: MessageMetaInput } {
    const sc = parseIntentShortcut(raw);
    const k = intent ?? sc?.intent ?? null;
    const meta: MessageMetaInput = {};
    if (k) meta.intent = k;
    if (k === 'action' && assignees) meta.assigneeIds = assignees;
    if (k === 'action' && due) meta.dueAt = dueIso(due);
    if (receipts !== undefined && policy.allowReadReceipts) meta.requestReceipts = receipts;
    return { body: sc ? sc.rest : raw, meta };
  }

  // ---- respectful delivery
  const plan = useMemo(() => {
    if (!body || (body.startsWith('/') && !shortcut)) return null;
    const ids = deliveryRecipientIds(me.userId, channel, body);
    const people = ids.map((id) => memberMap.get(id)).filter((m) => !!m);
    return deliveryPlan(people.map((m) => ({ userId: m.userId, displayName: m.displayName, timezone: m.timezone, dndUntil: m.dndUntil, dndSchedule: m.dndSchedule, isBot: m.isBot, deactivated: m.deactivated })));
  }, [body, shortcut, me.userId, channel, memberMap]);
  const prompt = plan ? deliveryPrompt(plan, new Date(), localTimeZone()) : null;
  const promptKey = plan ? plan.offline.map((o) => o.userId).join(',') : '';

  function delivery(onDeliverThen: (at: Date) => void, onSendNow: () => void, disabled: boolean): ReactNode {
    if (!enabled || !prompt || !plan || dismissed === promptKey) return null;
    return (
      <div className="delivery-prompt" role="status">
        <Icon name="moon" size={15} />
        <span className="grow">
          {prompt.text}
          {prompt.detail && <span className="muted"> {prompt.detail}</span>}
        </span>
        {plan.deliverAt && (
          <button type="button" className="btn sm primary" disabled={disabled} onClick={() => onDeliverThen(plan.deliverAt!)}>
            Deliver then
          </button>
        )}
        <button type="button" className="btn sm" disabled={disabled} onClick={onSendNow}>
          Send now
        </button>
        <button type="button" className="icon-btn sm" aria-label="Hide this suggestion" data-tooltip="Hide" onClick={() => setDismissed(promptKey)}>
          <Icon name="close" size={14} />
        </button>
      </div>
    );
  }

  // ---- controls
  const items: MenuEntry[] = [
    { heading: 'Tag this message' },
    ...INTENT_KINDS.map((k) => ({ label: INTENT_INFO[k].label, hint: k === 'fyi' ? '/fyi' : k === 'action' ? '/action' : '/needs-reply', checked: kind === k, onSelect: () => setIntent(kind === k ? null : k) })),
    ...(kind ? [{ label: 'No tag', icon: 'close' as const, onSelect: () => (setIntent(null), setAssignees(null), setDue('')) }] : []),
    ...(policy.allowReadReceipts
      ? (['sep', { label: 'Request read receipts', hint: autoReceipts ? 'On here' : undefined, checked: receiptsOn, onSelect: () => setReceipts(!receiptsOn) }] as MenuEntry[])
      : []),
  ];

  const button = enabled ? (
    <>
      <button
        ref={btn}
        type="button"
        className={`cb-btn ${kind || receipts ? 'on' : ''}`}
        aria-label="Tag message"
        data-tooltip="Tag: FYI, Needs reply, Action needed"
        aria-haspopup="menu"
        aria-expanded={menu}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setMenu((o) => !o)}
      >
        <Icon name="flag" size={16} />
      </button>
      {menu && <MenuPopup anchor={btn} items={items} label="Tag this message" width={260} onClose={() => setMenu(false)} />}
    </>
  ) : null;

  const names = (ids: string[]) => ids.map((id) => memberMap.get(id)?.displayName ?? 'Someone').join(', ');
  const chip =
    enabled && (kind || receiptsOn) ? (
      <div className="composer-tags">
        {kind && (
          <span className={`intent-label ${kind}`}>
            {INTENT_INFO[kind].label}
            {intent && (
              <button type="button" className="intent-x" aria-label="Remove tag" onClick={() => (setIntent(null), setAssignees(null), setDue(''))}>
                <Icon name="close" size={10} strokeWidth={2.8} />
              </button>
            )}
          </span>
        )}
        {kind === 'action' && (
          <>
            <button type="button" className="composer-tag-btn" onClick={() => setPicking(true)}>
              <Icon name="users" size={13} /> {targets.length ? names(targets) : 'Assign people'}
              {!assignees && targets.length > 0 && <span className="muted"> (mentioned)</span>}
            </button>
            <label className="composer-tag-btn">
              <Icon name="calendar" size={13} />
              <span className="sr-only">Due date</span>
              <input type="date" value={due} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setDue(e.target.value)} aria-label="Due date (optional)" />
            </label>
          </>
        )}
        {kind === 'reply' && <span className="composer-tag-hint">{targets.length ? `Tracks replies from ${names(targets)}` : 'Mention people to track their replies'}</span>}
        {kind === 'fyi' && <span className="composer-tag-hint">No response needed</span>}
        {receiptsOn && (
          <span className="composer-tag-btn passive" title={autoReceipts && receipts === undefined ? 'On automatically for this message' : undefined}>
            <Icon name="eye" size={13} /> Read receipts
            <button type="button" className="intent-x" aria-label="Turn off read receipts" onClick={() => setReceipts(false)}>
              <Icon name="close" size={10} strokeWidth={2.8} />
            </button>
          </span>
        )}
      </div>
    ) : null;

  const picker = picking ? (
    <AssigneePicker
      initial={targets}
      candidates={members.filter((m) => !m.deactivated && !m.isBot).map((m) => m.userId)}
      onClose={() => setPicking(false)}
      onSave={(ids) => (setAssignees(ids), setIntent('action'), setPicking(false))}
    />
  ) : null;

  return { button, chip, picker, delivery, finalize, reset, enabled };
}

function AssigneePicker({ initial, candidates, onSave, onClose }: { initial: string[]; candidates: string[]; onSave: (ids: string[]) => void; onClose: () => void }) {
  const { memberMap, me } = useWorkspace();
  const [sel, setSel] = useState<string[]>(initial);
  const [q, setQ] = useState('');
  const shown = candidates
    .map((id) => memberMap.get(id)!)
    .filter((m) => m && m.displayName.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => Number(sel.includes(b.userId)) - Number(sel.includes(a.userId)) || a.displayName.localeCompare(b.displayName))
    .slice(0, 50);
  return (
    <Modal
      title="Assign people"
      subtitle="Each person gets a Done checkbox on the message"
      size="sm"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" onClick={() => onSave(sel)}>
            Assign {sel.length || ''}
          </button>
        </>
      }
    >
      <label className="input-with-icon">
        <Icon name="search" size={16} />
        <span className="sr-only">Find people</span>
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find people" />
      </label>
      <ul className="assignee-list">
        {shown.map((m) => (
          <li key={m.userId}>
            <label className="assignee-row">
              <input type="checkbox" checked={sel.includes(m.userId)} onChange={(e) => setSel((l) => (e.target.checked ? [...l, m.userId] : l.filter((x) => x !== m.userId)))} />
              <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={24} />
              <span className="grow">
                {m.displayName}
                {m.userId === me.userId ? ' (you)' : ''}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </Modal>
  );
}
