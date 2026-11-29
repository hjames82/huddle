import { useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { EMAIL_VISIBILITY_LABELS, OWNER_ONLY_NOTE, type Channel, type EmailVisibility, type Member, type WorkspaceSettings } from '@huddle/shared';
import { api, errMsg } from '../../lib/api';
import { useWorkspace } from '../../state/workspace';
import { Modal } from '../../components/Modal';
import { Toggle } from '../../components/Toggle';
import { Button } from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';

/**
 * harden: admin UI for the security fixes —
 *  - "Make guest" asks which channels the person keeps (they leave the rest);
 *  - owner-only policies show read-only for admins, with a note;
 *  - who can see email addresses, and whether guests can message anyone.
 */

/** Small "Owners only" marker for a setting an admin can see but not change. */
export function OwnerOnlyTag() {
  return (
    <span className="tag owner-only" title={OWNER_ONLY_NOTE}>
      <Icon name="lock" size={11} /> Owners only
    </span>
  );
}

/** Wraps controls so admins see them read-only (a disabled fieldset disables every input inside). */
export function OwnerLock({ locked, children }: { locked: boolean; children: ReactNode }) {
  if (!locked) return <>{children}</>;
  return (
    <fieldset className="owner-lock" disabled aria-describedby="owner-only-note">
      {children}
    </fieldset>
  );
}

/** Shown at the top of a policy page when some of its settings are owner-only. */
export function OwnerOnlyNotice() {
  const { me } = useWorkspace();
  if (me.role === 'owner') return null;
  return (
    <p className="hint-box owner-only-note" id="owner-only-note">
      <Icon name="lock" size={14} />
      <span>
        Settings marked <b>Owners only</b> — sign-in methods, two-factor, confirmed emails, email domains, who sees email addresses, guest messaging and retention — can only be changed by a
        workspace owner. You can see them here.
      </span>
    </p>
  );
}

type ContactPolicy = Pick<WorkspaceSettings, 'showEmailTo' | 'guestsCanMessageAnyone'>;

/** Who sees email addresses / phone numbers, and guest DMs (Admin → Security). `Row` is the page's setting row. */
export function ContactPolicyRows({
  value,
  onChange,
  Row,
}: {
  value: ContactPolicy;
  onChange: (p: Partial<ContactPolicy>) => void;
  Row: ComponentType<{ title: string; hint?: string; children: ReactNode; ownerOnly?: boolean }>;
}) {
  return (
    <>
      <Row
        title="Who can see email addresses and phone numbers"
        hint="Everywhere people appear: member lists, profiles, search and the API. Everyone always sees their own."
        ownerOnly
      >
        <select value={value.showEmailTo} aria-label="Who can see email addresses" onChange={(e) => onChange({ showEmailTo: e.target.value as EmailVisibility })}>
          {(Object.keys(EMAIL_VISIBILITY_LABELS) as EmailVisibility[]).map((k) => (
            <option key={k} value={k}>
              {EMAIL_VISIBILITY_LABELS[k]}
            </option>
          ))}
        </select>
      </Row>
      <Row
        title="Guests can message anyone"
        hint="Off: guests can only start or continue direct messages with people who share a channel with them, and only see those people."
        ownerOnly
      >
        <Toggle label="Guests can message anyone" on={value.guestsCanMessageAnyone} onChange={(v) => onChange({ guestsCanMessageAnyone: v })} />
      </Row>
    </>
  );
}

/**
 * Admin → Members → role → Guest. Guests only see the channels they're in, so the admin picks
 * which ones the person keeps; they leave every other public and private channel. Their
 * channels are listed first and none are pre-selected: keeping access is a deliberate choice.
 */
export function DemoteToGuestDialog({ member, onClose, onDone }: { member: Member; onClose: () => void; onDone: () => void }) {
  const { wid } = useWorkspace();
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [theirs, setTheirs] = useState<Set<string>>(new Set());
  const [keep, setKeep] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([api.adminChannels(wid), api.memberChannels(wid, member.userId)]).then(
      ([c, m]) => {
        setChannels(c.channels.filter((x) => (x.kind === 'public' || x.kind === 'private') && !x.isArchived));
        setTheirs(new Set(m.channelIds));
      },
      (e) => setErr(errMsg(e)),
    );
  }, [wid, member.userId]);

  const sorted = useMemo(
    () => [...(channels ?? [])].sort((a, b) => Number(theirs.has(b.id)) - Number(theirs.has(a.id)) || a.name.localeCompare(b.name)),
    [channels, theirs],
  );
  const leaving = [...theirs].filter((id) => !keep.includes(id) && channels?.some((c) => c.id === id)).length;

  async function submit() {
    setBusy(true);
    setErr(null);
    try {
      await api.changeMemberRole(wid, member.userId, { role: 'guest', channelIds: keep });
      onDone();
      onClose();
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`Make ${member.displayName} a guest`}
      subtitle="Guests only see the channels they’re in. Choose what they keep — they leave every other channel."
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" disabled={busy || keep.length === 0} onClick={submit}>
            {busy ? 'Saving…' : keep.length ? `Make guest, keep ${keep.length} channel${keep.length === 1 ? '' : 's'}` : 'Pick at least one channel'}
          </Button>
        </>
      }
    >
      <div className="form demote-guest">
        {!channels && !err && <p className="muted">Loading channels…</p>}
        {channels && (
          <fieldset className="check-group demote-list">
            <legend>Channels {member.displayName} keeps</legend>
            {sorted.map((c) => (
              <label key={c.id} className="check">
                <input type="checkbox" checked={keep.includes(c.id)} onChange={(e) => setKeep((l) => (e.target.checked ? [...l, c.id] : l.filter((x) => x !== c.id)))} />
                <Icon name={c.kind === 'private' ? 'lock' : 'hash'} size={14} />
                <span className="grow">{c.name}</span>
                {theirs.has(c.id) && <span className="tag">member</span>}
              </label>
            ))}
          </fieldset>
        )}
        {channels && (
          <p className="hint">
            {leaving > 0 ? `They’ll leave ${leaving} channel${leaving === 1 ? '' : 's'} they’re in now. ` : ''}Direct messages stay, but guests can only keep messaging people who share a channel with them.
            The change is recorded in the audit log.
          </p>
        )}
        {err && <div className="error-box">{err}</div>}
      </div>
    </Modal>
  );
}
