import React, { useEffect, useRef } from 'react';
import { Pressable, View } from 'react-native';
import { isRetryableSendError, newClientMsgId, pendingMessage, PENDING_ID_PREFIX, type Message, type MessageMetaInput, type OutgoingMessage } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { Icon } from '../ui/Icon';
import { Text } from '../ui/Text';

/**
 * polish: the mobile outbox. A sent message appears at once ("Sending…") in the store, posts in the
 * background, and stays as "Not sent · Retry · Delete" if it fails. Retries reuse the client id, so the
 * server never posts it twice. Network failures retry by themselves when the connection is back.
 */
type Dispatch = ReturnType<typeof useStore>['actions']['dispatch'];
interface Entry {
  wid: string;
  o: OutgoingMessage;
  msg: Message;
  retryable: boolean;
  onSent?: (m: Message) => void;
}
const entries = new Map<string, Entry>();
let dispatchRef: Dispatch | null = null;

async function post(e: Entry) {
  const d = dispatchRef;
  try {
    const { message } = await api.sendOutgoing(e.wid, e.o);
    entries.delete(e.o.clientMsgId);
    d?.({ type: 'message', message }); // replaces the pending copy (same clientMsgId)
    e.onSent?.(message);
  } catch (err) {
    e.retryable = isRetryableSendError(err);
    d?.({ type: 'message/patch', id: e.msg.id, patch: { pending: 'failed', pendingError: e.retryable ? 'No connection' : errorMessage(err) } });
  }
}

export function sendQueued(
  dispatch: Dispatch,
  wid: string,
  userId: string,
  b: { channelId: string; body: string; parentId?: string; attachmentIds?: string[]; alsoInChannel?: boolean; meta?: MessageMetaInput },
  onSent?: (m: Message) => void,
) {
  dispatchRef = dispatch;
  const o: OutgoingMessage = { clientMsgId: newClientMsgId(), ...b };
  const msg = pendingMessage(o, { workspaceId: wid, userId });
  const e: Entry = { wid, o, msg, retryable: true, onSent };
  entries.set(o.clientMsgId, e);
  dispatch({ type: 'message', message: msg });
  void post(e);
}

export function retrySend(clientMsgId: string) {
  const e = entries.get(clientMsgId);
  if (!e || !dispatchRef) return;
  dispatchRef({ type: 'message/patch', id: e.msg.id, patch: { pending: 'sending', pendingError: undefined } });
  void post(e);
}

export function discardSend(clientMsgId: string) {
  const e = entries.get(clientMsgId);
  entries.delete(clientMsgId);
  if (e) dispatchRef?.({ type: 'message/remove', channelId: e.o.channelId, messageId: e.msg.id, parentId: e.o.parentId ?? null });
}

/** Retry network failures when the realtime connection comes back. Mount once (root). */
export function useOutboxAutoRetry() {
  const { state, actions } = useStore();
  const was = useRef(state.connected);
  dispatchRef = actions.dispatch;
  useEffect(() => {
    if (state.connected && !was.current) for (const e of entries.values()) if (e.retryable && e.msg.id.startsWith(PENDING_ID_PREFIX)) retrySend(e.o.clientMsgId);
    was.current = state.connected;
  }, [state.connected]);
}

/** "Sending…" / "Not sent · Retry · Delete" under an optimistic message. */
export function PendingStatus({ m }: { m: Message }) {
  const t = useTheme();
  if (!m.pending || !m.clientMsgId) return null;
  const id = m.clientMsgId;
  if (m.pending === 'sending')
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 }} accessibilityLiveRegion="polite">
        <Icon name="clock" size={12} color={t.muted} />
        <Text style={{ color: t.muted, fontSize: 12 }}>Sending…</Text>
      </View>
    );
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 4 }} accessibilityLiveRegion="assertive">
      <Icon name="alert-circle" size={13} color={t.danger} />
      <Text style={{ color: t.danger, fontSize: 13, fontWeight: '700' }}>Not sent{m.pendingError ? ` — ${m.pendingError}` : ''}</Text>
      <Pressable onPress={() => retrySend(id)} accessibilityRole="button" accessibilityLabel="Retry sending" hitSlop={10} style={{ paddingHorizontal: 4, minHeight: 28, justifyContent: 'center' }}>
        <Text style={{ color: t.accentInk, fontWeight: '700', fontSize: 13 }}>Retry</Text>
      </Pressable>
      <Pressable onPress={() => discardSend(id)} accessibilityRole="button" accessibilityLabel="Delete unsent message" hitSlop={10} style={{ paddingHorizontal: 4, minHeight: 28, justifyContent: 'center' }}>
        <Text style={{ color: t.danger, fontWeight: '700', fontSize: 13 }}>Delete</Text>
      </Pressable>
    </View>
  );
}

/** Root hook host (no UI). */
export function OutboxHost() {
  useOutboxAutoRetry();
  return null;
}

/** Above the composer: offline / reconnecting (after a short grace period), and how sends behave meanwhile. */
export function ConnectionNotice() {
  const t = useTheme();
  const { state } = useStore();
  const [late, setLate] = React.useState(false);
  useEffect(() => {
    if (state.connected) return setLate(false);
    const timer = setTimeout(() => setLate(true), 2500);
    return () => clearTimeout(timer);
  }, [state.connected]);
  if (state.connected || !late) return null;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 4, paddingBottom: 6 }} accessibilityLiveRegion="polite" accessibilityRole="text">
      <Icon name="wifi-off" size={14} color={t.muted} />
      <Text style={{ color: t.muted, fontSize: 13, flex: 1 }}>Reconnecting… Messages you send now are sent when you’re back online.</Text>
    </View>
  );
}
