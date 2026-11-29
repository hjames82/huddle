import { useCallback, useEffect, useState } from 'react';
import { Alert, Linking, Platform, Share } from 'react-native';
import { router } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { parseCollabLink, parsePermalink, permalinkPath, permalinkUrl, type Channel, type Message, type ThreadState, type WorkspaceSummary } from '@huddle/shared';
import { api, errorMessage } from './api';
import { WEB_URL } from './config';
import { useStore } from './store';
import type { SheetAction } from './components/ActionSheet';

/** Shareable https link to a message (opens the web app, or this app via huddle://). */
export function messageLink(m: Pick<Message, 'workspaceId' | 'channelId' | 'id'>) {
  return permalinkUrl(WEB_URL, m);
}

/** Open a link from a message body: message links open in the app, the rest in the browser. */
export function openLink(url: string) {
  const p = parsePermalink(url);
  const c = parseCollabLink(url); // collab: canvases and lists open in the app
  if (p) router.push(permalinkPath(p.workspaceId, p.channelId, p.messageId));
  else if (c) router.push(c.kind === 'canvas' ? `/canvas/${c.id}` : `/list/${c.id}`);
  else Linking.openURL(url).catch(() => {});
}

/** Extra long-press actions: copy link, share via the system sheet, forward, mark unread. */
export function threadSheetActions(
  target: Message,
  ws: WorkspaceSummary,
  channel: Channel,
  onMarkedUnread?: (m: Message, lastReadAt: string) => void,
  toast?: (text: string) => void,
): SheetAction[] {
  const url = messageLink(target);
  const out: SheetAction[] = [
    { label: 'Copy link', icon: 'link', onPress: () => void Clipboard.setStringAsync(url).then(() => toast?.('Link copied')) },
    {
      label: 'Share…',
      icon: 'share',
      onPress: async () => {
        try {
          if (Platform.OS === 'web' && !(navigator as { share?: unknown }).share) {
            await Clipboard.setStringAsync(url);
            if (toast) toast('Link copied');
            else Alert.alert('Link copied');
          } else await Share.share(Platform.OS === 'ios' ? { url } : { message: url });
        } catch {
          /* dismissed */
        }
      },
    },
    { label: 'Forward to a conversation…', icon: 'corner-up-right', onPress: () => router.push(`/share/${target.id}`) },
  ];
  if (channel.isMember) {
    out.push({
      label: 'Mark unread',
      icon: 'eye-off',
      onPress: () => {
        const scope = target.parentId && !target.alsoInChannel ? 'thread' : 'channel';
        api
          .markUnreadFrom(ws.id, target.id, scope)
          .then((r) => onMarkedUnread?.(target, r.lastReadAt))
          .catch((e) => Alert.alert('Could not mark unread', errorMessage(e)));
      },
    });
  }
  return out;
}

/** Number of followed threads with unread replies, kept live over the socket. */
export function useUnreadThreads() {
  const { state, actions } = useStore();
  const wid = state.workspace?.id;
  const enabled = !!state.workspace?.settings.features.threads;
  const [count, setCount] = useState(0);
  const refresh = useCallback(() => {
    if (!wid || !enabled) return setCount(0);
    api
      .unreadThreads(wid)
      .then((r) => setCount(r.unreadThreads))
      .catch(() => {});
  }, [wid, enabled]);
  // Refetch on workspace change and after every (re)connect.
  useEffect(refresh, [refresh, state.connected]);
  useEffect(() => {
    const sock = actions.getSocket();
    if (!sock || !wid) return;
    const fn = (p: { workspaceId: string; unreadThreads: number }) => p.workspaceId === wid && setCount(p.unreadThreads);
    sock.on('thread.updated', fn);
    return () => {
      sock.off('thread.updated', fn);
    };
  }, [actions, wid, state.connected]);
  return count;
}

/** Follow / read state for one thread, live across devices. */
export function useThreadState(rootId: string) {
  const { state, actions } = useStore();
  const wid = state.workspace?.id;
  const [ts, setTs] = useState<ThreadState | null>(null);
  useEffect(() => {
    if (!wid) return;
    api
      .getThreadState(wid, rootId)
      .then((r) => setTs(r.state))
      .catch(() => {});
  }, [wid, rootId, state.connected]);
  useEffect(() => {
    const sock = actions.getSocket();
    if (!sock || !wid) return;
    const fn = (p: ThreadState & { workspaceId: string }) =>
      p.workspaceId === wid && p.threadId === rootId && setTs({ threadId: p.threadId, following: p.following, lastReadAt: p.lastReadAt, unreadCount: p.unreadCount });
    sock.on('thread.updated', fn);
    return () => {
      sock.off('thread.updated', fn);
    };
  }, [actions, wid, rootId, state.connected]);
  return [ts, setTs] as const;
}
