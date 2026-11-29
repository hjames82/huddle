/**
 * Tiny pub/sub that re-publishes every realtime event the store's socket receives, so
 * features in their own files (drafts, reminders, …) can listen without touching the store.
 */
type Fn = (payload: any) => void;
const subs = new Map<string, Set<Fn>>();

export function publish(event: string, payload: unknown) {
  subs.get(event)?.forEach((f) => {
    try {
      f(payload);
    } catch {}
  });
}

export function subscribe(event: string, fn: Fn): () => void {
  if (!subs.has(event)) subs.set(event, new Set());
  subs.get(event)!.add(fn);
  return () => {
    subs.get(event)?.delete(fn);
  };
}
