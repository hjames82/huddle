/**
 * clients: client guests and client channels. Shared by server, web and mobile.
 *
 * A client is a guest from outside the company (a customer), labelled with their company.
 * Clients are only ever in client channels (and DMs with staff). In a conversation a client
 * sees only what staff (non-guests), they themselves and — when the workspace allows it —
 * people from the same client company wrote. The server enforces this everywhere; these
 * helpers only drive the UI.
 *
 * Only type imports from ./types here — types.ts imports DEFAULT_CLIENTS_SETTINGS from this file.
 */
import type { Channel, Member, Role } from './types';

export interface ClientsSettings {
  /** Clients from the same company can see each other's messages, reactions and profiles. */
  clientsSeeSameCompany: boolean;
}

export const DEFAULT_CLIENTS_SETTINGS: ClientsSettings = {
  clientsSeeSameCompany: true,
};

declare module './types' {
  interface WorkspaceSettings extends ClientsSettings {}
  interface Channel {
    // ---- clients
    /** A client channel: clients can be added; each client only sees staff and their own company. */
    clientChannel?: boolean;
  }
  interface Member {
    // ---- clients
    /** Guests only: this guest is a client. */
    isClient?: boolean;
    /** Clients only: the client's company ("Client company"), may be empty. */
    clientCompany?: string;
  }
  interface Message {
    // ---- clients
    /** Written by someone the viewer may not see: shown as "Message unavailable" (never carries content). */
    unavailable?: boolean;
  }
  interface Invite {
    isClient?: boolean;
    clientCompany?: string;
  }
}

export const MAX_CLIENT_COMPANY = 80;

/** Expiry presets offered by the "Invite a client" dialog (days; null = no end date). */
export const CLIENT_EXPIRY_PRESETS: { label: string; days: number | null }[] = [
  { label: 'No end date', days: null },
  { label: '30 days', days: 30 },
  { label: '90 days', days: 90 },
  { label: '6 months', days: 182 },
  { label: '1 year', days: 365 },
];

/** ISO end date for an expiry preset, from `now`. */
export function clientExpiryFromPreset(days: number | null, now = new Date()): string | null {
  if (days === null) return null;
  return new Date(now.getTime() + days * 86_400_000).toISOString();
}

export function isClientMember(m: Pick<Member, 'role'> & { isClient?: boolean } | null | undefined): boolean {
  return !!m && m.role === 'guest' && !!m.isClient;
}

/** "Client · Globex", or "Client" without a company. Null for anyone who isn't a client. */
export function clientBadge(m: Pick<Member, 'role'> & { isClient?: boolean; clientCompany?: string } | null | undefined): string | null {
  if (!isClientMember(m)) return null;
  const co = (m!.clientCompany ?? '').trim();
  return co ? `Client · ${co}` : 'Client';
}

/** Same-company test used by the UI (the server's SQL rule is the authority). */
export function sameClientCompany(a?: string | null, b?: string | null): boolean {
  const x = (a ?? '').trim().toLowerCase();
  return !!x && x === (b ?? '').trim().toLowerCase();
}

/** Who may mark a channel as a client channel (and invite clients into it): admins and the channel's managers. */
export function canManageClientChannel(role: Role, userId: string, channel: Pick<Channel, 'kind' | 'isArchived'> & { managerIds?: string[] }): boolean {
  if (role === 'guest' || channel.isArchived) return false;
  if (channel.kind !== 'public' && channel.kind !== 'private') return false;
  return role === 'owner' || role === 'admin' || !!channel.managerIds?.includes(userId);
}

/** Who may invite clients at all: admins, and members who manage at least one client channel (checked per channel). */
export function canInviteClients(role: Role): boolean {
  return role !== 'guest';
}

/** Group members for the admin "Clients" filter: company → clients (no company last, as ""). */
export function groupClientsByCompany<M extends Pick<Member, 'role' | 'displayName'> & { isClient?: boolean; clientCompany?: string }>(members: M[]): { company: string; members: M[] }[] {
  const groups = new Map<string, { company: string; members: M[] }>();
  for (const m of members) {
    if (!isClientMember(m)) continue;
    const company = (m.clientCompany ?? '').trim();
    const key = company.toLowerCase();
    if (!groups.has(key)) groups.set(key, { company, members: [] });
    groups.get(key)!.members.push(m);
  }
  const out = [...groups.values()];
  for (const g of out) g.members.sort((a, b) => a.displayName.localeCompare(b.displayName));
  return out.sort((a, b) => (!a.company ? 1 : !b.company ? -1 : a.company.localeCompare(b.company)));
}

// ---------------------------------------------------------------- API shapes

export interface ClientInviteInput {
  emails: string[];
  company: string;
  channelIds: string[];
  /** ISO date-time, or null for no end date. */
  guestExpiresAt?: string | null;
}

export interface ClientInviteResult {
  invites: { email: string; url: string; inviteId: string }[];
  /** Addresses skipped (already in the workspace as staff, or invalid for this workspace). */
  skipped: { email: string; reason: string }[];
}

export interface ClientChannelInput {
  name: string;
  topic?: string;
  description?: string;
  /** Staff to add along with you. */
  memberIds?: string[];
  /** Clients to invite straight away (optional). */
  invite?: Omit<ClientInviteInput, 'channelIds'> | null;
}

/** What a staff member sees in the "See this channel as <client>" preview. */
export interface ClientViewPreview {
  client: Member;
  channel: Channel;
  messages: import('./types').Message[];
  /** The people that client can see in this channel. */
  memberIds: string[];
  hasMore: boolean;
}
