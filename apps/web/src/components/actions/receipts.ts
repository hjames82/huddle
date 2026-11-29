import { useEffect, useState, type RefObject } from 'react';
import type { ReceiptSummary } from '@huddle/shared';
import { api } from '../../lib/api';
import { useSocketEvent } from '../../state/socket';

/**
 * Read receipts on the client:
 *  - `useReportSeen` tells the server, in batches, that a message which requests receipts was
 *    actually on screen (at least half visible, tab in the foreground) — never for ordinary messages.
 *  - `useReceiptSummary` loads "Seen by N of M" for messages the viewer may see receipts for
 *    (the server answers only for the sender and admins), batched, and keeps it live.
 */

// ---------------------------------------------------------------- reporting "seen"

const reported = new Set<string>();
const queue = new Map<string, Set<string>>(); // wid → ids
let timer: ReturnType<typeof setTimeout> | null = null;

function flush() {
  timer = null;
  for (const [wid, ids] of queue) {
    const list = [...ids];
    queue.delete(wid);
    for (let i = 0; i < list.length; i += 100) {
      const chunk = list.slice(i, i + 100);
      api.reportSeen(wid, chunk).catch(() => chunk.forEach((id) => reported.delete(id)));
    }
  }
}

function reportSeen(wid: string, id: string) {
  if (reported.has(id)) return;
  reported.add(id);
  if (!queue.has(wid)) queue.set(wid, new Set());
  queue.get(wid)!.add(id);
  if (!timer) timer = setTimeout(flush, 1200);
}

export function useReportSeen(ref: RefObject<HTMLElement | null>, wid: string, messageId: string, enabled: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el || reported.has(messageId) || typeof IntersectionObserver === 'undefined') return;
    let visible = false;
    const check = () => {
      if (visible && document.visibilityState === 'visible') {
        reportSeen(wid, messageId);
        cleanup();
      }
    };
    const io = new IntersectionObserver(
      (entries) => {
        visible = entries.some((e) => e.isIntersecting);
        check();
      },
      { threshold: 0.5 },
    );
    io.observe(el);
    document.addEventListener('visibilitychange', check);
    function cleanup() {
      io.disconnect();
      document.removeEventListener('visibilitychange', check);
    }
    return cleanup;
  }, [ref, wid, messageId, enabled]);
}

// ---------------------------------------------------------------- summaries

const summaries = new Map<string, ReceiptSummary | null>(); // null = loading / none
const listeners = new Map<string, Set<(s: ReceiptSummary | null) => void>>();
const pending = new Map<string, Set<string>>();
let sumTimer: ReturnType<typeof setTimeout> | null = null;

function publish(s: ReceiptSummary) {
  summaries.set(s.messageId, s);
  listeners.get(s.messageId)?.forEach((f) => f(s));
}

function loadSummaries() {
  sumTimer = null;
  for (const [wid, ids] of pending) {
    pending.delete(wid);
    const list = [...ids];
    for (let i = 0; i < list.length; i += 200) {
      api
        .receiptSummaries(wid, list.slice(i, i + 200))
        .then((r) => r.summaries.forEach(publish))
        .catch(() => list.forEach((id) => summaries.delete(id)));
    }
  }
}

function want(wid: string, id: string) {
  if (summaries.has(id)) return;
  summaries.set(id, null);
  if (!pending.has(wid)) pending.set(wid, new Set());
  pending.get(wid)!.add(id);
  if (!sumTimer) sumTimer = setTimeout(loadSummaries, 50);
}

/** Forget a cached summary so the next render reloads it (e.g. after opening the list). */
export function invalidateSummary(id: string) {
  summaries.delete(id);
}

export function useReceiptSummary(wid: string, messageId: string, enabled: boolean): ReceiptSummary | null {
  const [s, setS] = useState<ReceiptSummary | null>(() => summaries.get(messageId) ?? null);
  useEffect(() => {
    if (!enabled) return;
    if (!listeners.has(messageId)) listeners.set(messageId, new Set());
    const set = listeners.get(messageId)!;
    set.add(setS);
    want(wid, messageId);
    const cur = summaries.get(messageId);
    if (cur) setS(cur);
    return () => {
      set.delete(setS);
    };
  }, [wid, messageId, enabled]);
  useSocketEvent('receipts.updated', ({ workspaceId, summary }) => {
    if (enabled && workspaceId === wid && summary.messageId === messageId) publish(summary);
  });
  return enabled ? s : null;
}
