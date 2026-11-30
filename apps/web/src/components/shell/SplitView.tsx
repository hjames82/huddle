import { createContext, useCallback, useContext, type ReactNode } from 'react';
import { useLocation, useOutlet } from 'react-router-dom';
import { useWorkspace } from '../../state/workspace';
import { Icon, type IconName } from '../ui/Icon';

/** List pages that open conversations beside themselves (`/w/:wid/<page>/c/:cid…`). */
export const SPLIT_PAGES = ['today', 'actions', 'threads', 'unreads', 'search'] as const;
export type SplitPage = (typeof SPLIT_PAGES)[number];

const SplitCtx = createContext<SplitPage | null>(null);
/** The list page a conversation is open beside, or null when it has the whole content area. */
export const useSplitPage = () => useContext(SplitCtx);

const SPLIT_RE = new RegExp(`^/w/[^/]+/(${SPLIT_PAGES.join('|')})(?=/|$)`);

/**
 * Paths for opening a conversation in context: inside a list page it opens in that page's
 * right pane (keeping the list's own query, e.g. the search terms); elsewhere it opens as usual.
 * `rel` is relative to the workspace, e.g. `c/<id>/m/<id>?thread=<id>`.
 */
export function useConversationPath() {
  const { wid } = useWorkspace();
  const loc = useLocation();
  const page = SPLIT_RE.exec(loc.pathname)?.[1];
  return useCallback(
    (rel: string) => {
      if (!page) return `/w/${wid}/${rel}`;
      // Search keeps its query string so the results stay put.
      if (page === 'search') {
        const [path, qs = ''] = rel.split('?');
        const keep = new URLSearchParams(loc.search);
        for (const k of ['thread', 'focus', 'ctab']) keep.delete(k);
        for (const [k, v] of new URLSearchParams(qs)) keep.set(k === 'tab' ? 'ctab' : k, v);
        const s = keep.toString();
        return `/w/${wid}/search/${path}${s ? `?${s}` : ''}`;
      }
      return `/w/${wid}/${page}/${rel}`;
    },
    [wid, page, loc.search],
  );
}

/** The list page's own path (where a phone's back button goes from the open conversation). */
export function useSplitListPath(): string | null {
  const { wid } = useWorkspace();
  const loc = useLocation();
  const page = SPLIT_RE.exec(loc.pathname)?.[1];
  if (!page) return null;
  if (page !== 'search') return `/w/${wid}/${page}`;
  const keep = new URLSearchParams(loc.search);
  for (const k of ['thread', 'focus', 'ctab']) keep.delete(k);
  const s = keep.toString();
  return `/w/${wid}/search${s ? `?${s}` : ''}`;
}

/**
 * v2 three-pane content: a list pane (380px) and the selected conversation in context.
 * The detail is the nested route (`<page>/c/:cid`); without one, a quiet placeholder.
 * Phones show one of the two (the conversation when one is open).
 */
export function SplitView({ page, label, children, wide, emptyIcon = 'message', emptyTitle, emptyText, emptyExtra }: {
  page: SplitPage;
  label: string;
  children: ReactNode;
  /** A wider list (search results with filters). */
  wide?: boolean;
  emptyIcon?: IconName;
  emptyTitle?: string;
  emptyText?: ReactNode;
  /** Shown under the placeholder (e.g. the onboarding checklist on Today). */
  emptyExtra?: ReactNode;
}) {
  const outlet = useOutlet();
  return (
    <SplitCtx.Provider value={page}>
      <div className={`split ${outlet ? 'has-detail' : 'no-detail'} ${wide ? 'wide' : ''}`} data-split={page}>
        <section className="listpane" aria-label={label}>
          {children}
        </section>
        <div className="detail">
          {outlet ?? (
            <div className="detail-empty" role="note">
              <span className="detail-empty-mark" aria-hidden>
                <Icon name={emptyIcon} size={26} />
              </span>
              <h2>{emptyTitle ?? 'Nothing open'}</h2>
              <p>{emptyText ?? 'Pick something from the list to read it here, in context.'}</p>
              {emptyExtra}
            </div>
          )}
        </div>
      </div>
    </SplitCtx.Provider>
  );
}
