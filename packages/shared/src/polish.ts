// ---- polish: optimistic sends with a retry queue, first-run checklist, workflow run history.
import type { Message } from './types';
import type { MessageMetaInput } from './actions';

declare module './types' {
  interface Message {
    /** The sender's client-generated id (only set on messages posted with one). Lets the sender's
     *  apps match the server copy to the optimistic one, and makes a retried send idempotent. */
    clientMsgId?: string;
    /** Client-only: an optimistic message that is still being sent, or failed to send. */
    pending?: 'sending' | 'failed';
    /** Client-only: why the send failed (shown under "Not sent"). */
    pendingError?: string;
  }
}

/** What a queued send needs to (re)post. */
export interface OutgoingMessage {
  clientMsgId: string;
  channelId: string;
  body: string;
  parentId?: string;
  attachmentIds?: string[];
  alsoInChannel?: boolean;
  meta?: MessageMetaInput;
}

/** Prefix of optimistic message ids (never a server UUID). */
export const PENDING_ID_PREFIX = 'pending:';

export const isPendingMessage = (m: Pick<Message, 'id'>) => m.id.startsWith(PENDING_ID_PREFIX);

/** A random v4 UUID (crypto.randomUUID where available — the server requires a UUID). */
export function newClientMsgId(): string {
  const c: any = (globalThis as any).crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** The optimistic copy of an outgoing message, shown right away with a "Sending…" state. */
export function pendingMessage(o: OutgoingMessage, ctx: { workspaceId: string; userId: string; now?: Date }): Message {
  return {
    id: `${PENDING_ID_PREFIX}${o.clientMsgId}`,
    clientMsgId: o.clientMsgId,
    workspaceId: ctx.workspaceId,
    channelId: o.channelId,
    userId: ctx.userId,
    parentId: o.parentId ?? null,
    body: o.body,
    mentions: [],
    editedAt: null,
    createdAt: (ctx.now ?? new Date()).toISOString(),
    replyCount: 0,
    lastReplyAt: null,
    reactions: [],
    attachments: [],
    pinned: false,
    alsoInChannel: !!o.alsoInChannel,
    pending: 'sending',
  };
}

/**
 * Put a message from the server into a list that may hold its optimistic copy: the copy is
 * replaced in place (so it doesn't jump), and nothing is duplicated if it's already there.
 */
export function settlePending(list: Message[], real: Message): Message[] {
  const pid = real.clientMsgId ? `${PENDING_ID_PREFIX}${real.clientMsgId}` : null;
  const hasReal = list.some((m) => m.id === real.id);
  if (pid && list.some((m) => m.id === pid)) {
    return hasReal ? list.filter((m) => m.id !== pid) : list.map((m) => (m.id === pid ? real : m));
  }
  return hasReal ? list : [...list, real];
}

/** Mark an optimistic message as failed (or back to sending for a retry). */
export function markPending(list: Message[], clientMsgId: string, state: 'sending' | 'failed', error?: string): Message[] {
  const pid = `${PENDING_ID_PREFIX}${clientMsgId}`;
  return list.map((m) => (m.id === pid ? { ...m, pending: state, pendingError: state === 'failed' ? error : undefined } : m));
}

/** Errors worth retrying automatically when the connection comes back (network, 5xx, 429). */
export function isRetryableSendError(e: unknown): boolean {
  const status = (e as { status?: number })?.status;
  if (typeof status !== 'number') return true; // fetch threw: offline / DNS / reset
  return status >= 500 || status === 429 || status === 408;
}

// ---- first-run checklist (new workspace owners)

export type OnboardingStepId = 'invite' | 'channel' | 'email' | 'mobile' | 'today';

export interface OnboardingState {
  /** Steps done, detected from the workspace (members, channels, email) or ticked by the owner. */
  done: OnboardingStepId[];
  dismissed: boolean;
  /** Shown only to owners of workspaces that are young enough to still need it. */
  eligible: boolean;
}

export const ONBOARDING_STEPS: { id: OnboardingStepId; title: string; hint: string }[] = [
  { id: 'invite', title: 'Invite your team', hint: 'Send invite links or allow your email domain.' },
  { id: 'channel', title: 'Create a channel', hint: 'One per project, team or topic.' },
  { id: 'email', title: 'Set up email', hint: 'So invites, sign-in codes and notifications reach people.' },
  { id: 'mobile', title: 'Install the mobile app', hint: 'Get notified and reply on the go.' },
  { id: 'today', title: 'Try Today', hint: 'Everything that needs you, in one list.' },
];
