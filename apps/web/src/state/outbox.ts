import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  isRetryableSendError,
  markPending,
  newClientMsgId,
  pendingMessage,
  type Message,
  type MessageMetaInput,
  type OutgoingMessage,
} from '@huddle/shared';
import { api, errMsg } from '../lib/api';

/**
 * polish: the outbox. Messages show up immediately as "Sending…", post in the background, and on
 * failure stay in the conversation as "Not sent" with Retry / Delete (like Slack). Retries reuse the
 * client id, so the server never posts the same message twice. Failed sends that failed because of
 * the network are retried automatically when the browser comes back online.
 */
interface Entry {
  wid: string;
  o: OutgoingMessage;
  msg: Message;
  /** Resolves with the server copy, for callers that want to splice it in. */
  onSent?: (m: Message) => void;
  /** The last failure was the network (or a 5xx): retried automatically when back online. */
  retryable?: boolean;
}

let entries: Entry[] = [];
const listeners = new Set<() => void>();
const emitChange = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
const snapshot = () => entries;

function update(clientMsgId: string, fn: (e: Entry) => Entry | null) {
  entries = entries.flatMap((e) => {
    if (e.o.clientMsgId !== clientMsgId) return [e];
    const n = fn(e);
    return n ? [n] : [];
  });
  emitChange();
}

async function post(e: Entry) {
  try {
    const { message } = await api.sendOutgoing(e.wid, e.o);
    update(e.o.clientMsgId, () => null);
    e.onSent?.(message);
  } catch (err) {
    const retryable = isRetryableSendError(err);
    const why = retryable ? 'No connection' : errMsg(err);
    update(e.o.clientMsgId, (x) => ({ ...x, retryable, msg: markPending([x.msg], x.o.clientMsgId, 'failed', why)[0] }));
  }
}

/** Queue a message: it appears at once and posts in the background. */
export function sendQueued(
  wid: string,
  userId: string,
  b: { channelId: string; body: string; parentId?: string; attachmentIds?: string[]; alsoInChannel?: boolean; meta?: MessageMetaInput },
  onSent?: (m: Message) => void,
) {
  const o: OutgoingMessage = { clientMsgId: newClientMsgId(), ...b };
  const msg = pendingMessage(o, { workspaceId: wid, userId });
  const e: Entry = { wid, o, msg, onSent };
  entries = [...entries, e];
  emitChange();
  void post(e);
  return msg;
}

export function retrySend(clientMsgId: string) {
  const e = entries.find((x) => x.o.clientMsgId === clientMsgId);
  if (!e || e.msg.pending === 'sending') return;
  update(clientMsgId, (x) => ({ ...x, msg: markPending([x.msg], clientMsgId, 'sending')[0] }));
  void post(entries.find((x) => x.o.clientMsgId === clientMsgId)!);
}

export function discardSend(clientMsgId: string) {
  update(clientMsgId, () => null);
}

/** The text of a failed send, so "Edit" can put it back in the composer. */
export const outgoingBody = (clientMsgId: string) => entries.find((x) => x.o.clientMsgId === clientMsgId)?.o.body ?? '';

/**
 * Pending messages of one timeline: a channel (top-level messages and "also send to channel"
 * replies) or a thread (parentId). Drops any copy the server already delivered in `loaded`.
 */
export function useOutbox(wid: string, channelId: string, parentId: string | null, loaded: Message[]): Message[] {
  const all = useSyncExternalStore(subscribe, snapshot);
  return useMemo(() => {
    const seen = new Set(loaded.map((m) => m.clientMsgId).filter(Boolean));
    return all
      .filter((e) => e.wid === wid && e.o.channelId === channelId && !seen.has(e.o.clientMsgId))
      .filter((e) => (parentId ? e.o.parentId === parentId : !e.o.parentId || e.o.alsoInChannel))
      .map((e) => e.msg);
  }, [all, wid, channelId, parentId, loaded]);
}

/** How many sends are waiting or failed (the offline banner mentions them). */
export function useOutboxCount() {
  const all = useSyncExternalStore(subscribe, snapshot);
  return { sending: all.filter((e) => e.msg.pending === 'sending').length, failed: all.filter((e) => e.msg.pending === 'failed').length };
}

/** Retry network failures when the browser is back online. Mount once. */
export function useOutboxAutoRetry() {
  useEffect(() => {
    const again = () => {
      for (const e of entries) if (e.msg.pending === 'failed' && e.retryable) retrySend(e.o.clientMsgId);
    };
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, []);
}

// Leaving with unsent messages loses them: ask first.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (ev) => {
    if (entries.length) {
      ev.preventDefault();
      ev.returnValue = '';
    }
  });
}
