import { Suspense, lazy, type ComponentType } from 'react';

/** A spinner-free placeholder that keeps the page's frame while a route chunk loads. */
export function RouteLoading() {
  return (
    <div className="route-loading" role="status" aria-live="polite">
      <span className="sr-only">Loading…</span>
    </div>
  );
}

/**
 * polish: code-split a page that is a named export. Returns a component that renders the page
 * inside its own Suspense boundary, so routes can use it like any other element. A failed chunk
 * load (an old tab after a deploy) reloads the page once instead of showing a blank screen.
 */
export function lazyPage<P extends object>(load: () => Promise<Record<string, unknown>>, name: string): ComponentType<P> {
  const Lazy = lazy(async () => {
    try {
      const m = await load();
      try {
        sessionStorage.removeItem('huddle.chunkReload');
      } catch {
        /* ignore */
      }
      return { default: m[name] as ComponentType<P> };
    } catch (e) {
      let reloaded = false;
      try {
        reloaded = sessionStorage.getItem('huddle.chunkReload') === '1';
        if (!reloaded) sessionStorage.setItem('huddle.chunkReload', '1');
      } catch {
        reloaded = true;
      }
      if (!reloaded) window.location.reload();
      throw e;
    }
  });
  function Page(props: P) {
    return (
      <Suspense fallback={<RouteLoading />}>
        <Lazy {...(props as any)} />
      </Suspense>
    );
  }
  Page.displayName = `Lazy(${name})`;
  return Page;
}
