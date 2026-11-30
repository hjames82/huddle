import { useCallback, useEffect, useRef, useState } from 'react';
import { errMsg } from './api';

/**
 * scale (P1-2): a list loaded page by page with the server's cursor. `items` starts null (loading);
 * `loadMore` appends the next page; changing `deps` starts over.
 */
export function usePaged<T>(fetchPage: (cursor: string | null) => Promise<{ items: T[]; nextCursor: string | null }>, deps: unknown[]) {
  const [items, setItems] = useState<T[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gen = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const fetcher = useCallback(fetchPage, deps);

  useEffect(() => {
    const g = ++gen.current;
    setItems(null);
    setCursor(null);
    setError(null);
    setLoading(true);
    fetcher(null)
      .then((r) => {
        if (g !== gen.current) return;
        setItems(r.items);
        setCursor(r.nextCursor);
      })
      .catch((e) => g === gen.current && setError(errMsg(e)))
      .finally(() => g === gen.current && setLoading(false));
  }, [fetcher]);

  const loadMore = useCallback(async () => {
    if (!cursor || loading) return;
    const g = gen.current;
    setLoading(true);
    try {
      const r = await fetcher(cursor);
      if (g !== gen.current) return;
      setItems((l) => [...(l ?? []), ...r.items]);
      setCursor(r.nextCursor);
    } catch (e) {
      if (g === gen.current) setError(errMsg(e));
    } finally {
      if (g === gen.current) setLoading(false);
    }
  }, [cursor, loading, fetcher]);

  return { items, setItems, hasMore: !!cursor, loadMore, loading, error };
}

/** Loads the next page when it scrolls into view (infinite scroll), with a button as a fallback. */
export function LoadMore({ hasMore, loading, onMore, label = 'Load more' }: { hasMore: boolean; loading: boolean; onMore: () => void; label?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const more = useRef(onMore);
  more.current = onMore;
  useEffect(() => {
    const el = ref.current;
    if (!el || !hasMore || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && more.current(), { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore]);
  if (!hasMore) return null;
  return (
    <div className="load-more" ref={ref}>
      <button className="btn" onClick={onMore} disabled={loading}>
        {loading ? 'Loading…' : label}
      </button>
    </div>
  );
}
