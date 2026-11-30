import { canCreateChannel, canInvite, isAdmin, type Role, type WorkspaceSettings } from '@huddle/shared';
import type { MenuEntry } from '../ui/Menu';

/** clients: "Invite a client" and "New client channel" for the workspace menu (staff only). */
export function clientMenuItems(role: Role, s: WorkspaceSettings, open: (d: 'client' | 'clientChannel') => void): MenuEntry[] {
  if (role === 'guest' || !s.allowGuests) return [];
  const out: MenuEntry[] = [];
  if (canCreateChannel(role, 'private', s)) out.push({ label: 'New client channel', icon: 'briefcase', onSelect: () => open('clientChannel') });
  if (isAdmin(role) || canInvite(role, s, 'guest')) out.push({ label: 'Invite a client', icon: 'userPlus', onSelect: () => open('client') });
  return out;
}

/** In the regular invite dialog: a nudge to the client flow when inviting a guest. */
export function InviteClientHint({ onPick }: { onPick: () => void }) {
  return (
    <p className="hint client-invite-hint">
      Inviting someone from a client company?{' '}
      <button type="button" className="link-btn" onClick={onPick}>
        Invite a client
      </button>{' '}
      instead — they’ll only see your team and their own company.
    </p>
  );
}
