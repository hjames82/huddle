import { useCallback, useEffect, useRef, useState } from 'react';
import { inChannelTimeline, mergeMessage, type Message } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useOnReconnect } from '../lib/useReconnect';
import { useSocketEvent } from './socket';

const AROUND = 25;

/**
 * A channel's timeline: latest messages, or a window around a permalinked message, with
 * paging in both directions, realtime updates, and a resync after socket reconnects.
 */
export function useChannelMessages(wid: string, cid: string, target: string | null) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [hasMore, setHasMore] = useState(false);
  /** True while viewing older history (newer messages exist that aren't loaded). */
  const [hasNewer, setHasNewer] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [loadingNewer, setLoadingNewer] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The permalinked message couldn't be found (deleted or not visible). */
  const [targetMissing, setTargetMissing] = useState(false);
  const live = useRef(0);
  const state = useRef({ messages, hasNewer });
  state.current = { messages, hasNewer };

  const loadLatest = useCallback(async () => {
    const token = ++live.current;
    const r = await api.listMessagePage(wid, cid, { limit: 50 });
    if (token !== live.current) return;
    setMessages(r.messages);
    setHasMore(r.hasMore);
    setHasNewer(false);
  }, [wid, cid]);

  useEffect(() => {
    const token = ++live.current;
    setMessages([]);
    setLoading(true);
    setError(null);
    setTargetMissing(false);
    setHasNewer(false);
    (async () => {
      try {
        if (target) {
          try {
            const r = await api.listMessagePage(wid, cid, { around: target, limit: AROUND });
            if (token !== live.current) return;
            setMessages(r.messages);
            setHasMore(r.hasMore);
            setHasNewer(r.hasMoreAfter);
            return;
          } catch {
            if (token !== live.current) return;
            setTargetMissing(true);
          }
        }
        const r = await api.listMessagePage(wid, cid, { limit: 50 });
        if (token !== live.current) return;
        setMessages(r.messages);
        setHasMore(r.hasMore);
      } catch (e) {
        if (token === live.current) setError(errMsg(e));
      } finally {
        if (token === live.current) setLoading(false);
      }
    })();
  }, [wid, cid, target]);

  const loadOlder = useCallback(async () => {
    const first = state.current.messages[0];
    if (!first || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const r = await api.listMessagePage(wid, cid, { before: first.id });
      setMessages((l) => [...r.messages.filter((m) => !l.some((x) => x.id === m.id)), ...l]);
      setHasMore(r.hasMore);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoadingOlder(false);
    }
  }, [wid, cid, loadingOlder]);

  const loadNewer = useCallback(async () => {
    const last = state.current.messages.at(-1);
    if (!last || loadingNewer || !state.current.hasNewer) return;
    setLoadingNewer(true);
    try {
      const r = await api.listMessagePage(wid, cid, { after: last.id, limit: 50 });
      setMessages((l) => [...l, ...r.messages.filter((m) => !l.some((x) => x.id === m.id))]);
      setHasNewer(r.hasMoreAfter);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setLoadingNewer(false);
    }
  }, [wid, cid, loadingNewer]);

  /** Load older pages until `since` is covered (for "Jump to unread"). */
  const loadSince = useCallback(
    async (since: string) => {
      let list = state.current.messages;
      let more = true;
      for (let i = 0; i < 10 && more && list[0] && list[0].createdAt > since; i++) {
        const r = await api.listMessagePage(wid, cid, { before: list[0].id, limit: 100 });
        list = [...r.messages.filter((m) => !list.some((x) => x.id === m.id)), ...list];
        more = r.hasMore;
        setHasMore(r.hasMore);
      }
      setMessages(list);
    },
    [wid, cid],
  );

  // Messages sent while we were offline: reload the latest page and splice it in.
  useOnReconnect(() => {
    if (state.current.hasNewer) return; // reading old history; newer pages load on scroll
    api
      .listMessagePage(wid, cid, { limit: 50 })
      .then((r) => {
        setMessages((l) => {
          const start = r.messages[0];
          // Too much was missed to stitch together: show the latest page.
          if (!start || !l.length || (r.hasMore && start.createdAt > (l.at(-1)?.createdAt ?? ''))) return r.messages;
          const prev = new Map(l.map((m) => [m.id, m]));
          return [...l.filter((m) => m.createdAt < start.createdAt), ...r.messages.map((m) => mergeMessage(prev.get(m.id), m))];
        });
        if (!state.current.messages.length) setHasMore(r.hasMore);
      })
      .catch(() => {});
  });

  useSocketEvent('message.created', ({ message }) => {
    if (message.channelId !== cid || !inChannelTimeline(message) || state.current.hasNewer) return;
    setMessages((l) => (l.some((x) => x.id === message.id) ? l : [...l, message]));
  });
  useSocketEvent('message.updated', ({ message }) => {
    if (message.channelId !== cid || !inChannelTimeline(message)) return;
    setMessages((l) => l.map((x) => (x.id === message.id ? mergeMessage(x, message) : x)));
  });
  useSocketEvent('message.deleted', ({ channelId, messageId }) => {
    if (channelId !== cid) return;
    setMessages((l) => l.filter((x) => x.id !== messageId));
  });
  useSocketEvent('reaction.updated', ({ channelId, messageId, reactions }) => {
    if (channelId !== cid) return;
    setMessages((l) => l.map((x) => (x.id === messageId ? { ...x, reactions } : x)));
  });
  useSocketEvent('message.refs', ({ workspaceId, channelId, messageId, shared, unfurls }) => {
    if (workspaceId !== wid || channelId !== cid) return;
    setMessages((l) => l.map((x) => (x.id === messageId ? { ...x, shared, unfurls } : x)));
  });

  return {
    messages,
    setMessages,
    hasMore,
    hasNewer,
    loading,
    loadingOlder,
    loadingNewer,
    error,
    setError,
    targetMissing,
    loadOlder,
    loadNewer,
    loadSince,
    loadLatest,
  };
}
