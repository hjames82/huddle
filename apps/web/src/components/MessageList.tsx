import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import type { Message } from '@huddle/shared';
import { dayKey, dayLabel } from '../lib/time';
import { MessageItem } from './MessageItem';
import { imagesOf, LightboxProvider } from './Lightbox';

const GROUP_MS = 5 * 60 * 1000;

interface Props {
  messages: Message[];
  hasMore: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  interactive: boolean;
  inThread?: boolean;
  editingId: string | null;
  setEditingId: (id: string | null) => void;
  onChange: (m: Message) => void;
  onRemove: (id: string) => void;
  onOpenThread?: (m: Message) => void;
  header?: ReactNode;
  empty?: ReactNode;
  /** Rendered after the last message, inside the scrolling list (ephemeral notes). */
  footer?: ReactNode;
  /** Changing this key resets scroll to the bottom (e.g. switching channels). */
  resetKey: string;
  /** Draw a "New" line above this message (first unread). */
  newDividerId?: string | null;
  /** Scroll to and briefly highlight this message (permalinks). */
  focusId?: string | null;
  /** Newer messages exist below what's loaded (viewing old history). */
  hasNewer?: boolean;
  loadingNewer?: boolean;
  onLoadNewer?: () => void;
}

/** Scrollable message history with day dividers, author grouping and load-older-on-scroll. */
export function MessageList(p: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const prevHeight = useRef(0);
  const prevFirst = useRef<string | null>(null);
  const prevKey = useRef(p.resetKey);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const first = p.messages[0]?.id ?? null;
    if (prevKey.current !== p.resetKey) {
      prevKey.current = p.resetKey;
      stick.current = true;
    }
    if (prevFirst.current && first !== prevFirst.current && el.scrollHeight > prevHeight.current && !stick.current) {
      // Older messages were prepended: keep the viewport anchored.
      el.scrollTop += el.scrollHeight - prevHeight.current;
    } else if (stick.current) {
      el.scrollTop = el.scrollHeight;
    }
    prevFirst.current = first;
    prevHeight.current = el.scrollHeight;
  });

  // Permalinks: centre the target once it's rendered, and flash it.
  const focused = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !p.focusId || focused.current === p.focusId) return;
    const target = el.querySelector<HTMLElement>(`[data-id="${CSS.escape(p.focusId)}"]`);
    if (!target) return;
    focused.current = p.focusId;
    stick.current = false;
    target.scrollIntoView({ block: 'center' });
    prevHeight.current = el.scrollHeight;
    target.classList.add('flash');
    window.setTimeout(() => target.classList.remove('flash'), 2600);
  });

  // The list gets shorter when the composer grows or a phone keyboard opens: stay on the latest.
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  function onScroll() {
    const el = ref.current!;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    prevHeight.current = el.scrollHeight;
    if (el.scrollTop < 120 && p.hasMore && !p.loadingOlder) p.onLoadOlder();
    if (p.hasNewer) stick.current = false;
    if (p.hasNewer && !p.loadingNewer && el.scrollHeight - el.scrollTop - el.clientHeight < 200) p.onLoadNewer?.();
  }

  // Clicking an image opens a viewer that can step through every image in this list.
  const images = useMemo(() => imagesOf(p.messages), [p.messages]);

  let lastDay = '';
  return (
    <LightboxProvider images={images}>
    <div
      className="msg-list"
      ref={ref}
      onScroll={onScroll}
      // Images (signed file URLs) load after the first layout: stay pinned to the bottom when they do.
      onLoadCapture={() => {
        const el = ref.current;
        if (el && stick.current) el.scrollTop = el.scrollHeight;
      }}
    >
      {p.hasMore ? (
        <div className="load-older">{p.loadingOlder ? 'Loading older messages…' : <button className="btn ghost sm" onClick={p.onLoadOlder}>Load older messages</button>}</div>
      ) : (
        p.header
      )}
      {p.messages.length === 0 && !p.hasMore && p.empty}
      {p.messages.map((m, i) => {
        const prev = p.messages[i - 1];
        const dk = dayKey(m.createdAt);
        const newDay = dk !== lastDay;
        lastDay = dk;
        const compact =
          !newDay && !!prev && prev.userId === m.userId && (prev.app?.username ?? null) === (m.app?.username ?? null) && new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < GROUP_MS && !(prev.replyCount > 0 && !p.inThread) && !m.alsoInChannel && p.newDividerId !== m.id;
        return (
          <Fragment key={m.id}>
            {newDay && (
              <div className="day-divider" role="separator">
                <span>{dayLabel(m.createdAt)}</span>
              </div>
            )}
            {p.newDividerId === m.id && (
              <div className="new-divider" id="new-divider" role="separator" aria-label="New messages">
                <span>New</span>
              </div>
            )}
            <MessageItem
              message={m}
              compact={compact}
              interactive={p.interactive}
              inThread={p.inThread}
              editing={p.editingId === m.id}
              onEditingChange={(e) => p.setEditingId(e ? m.id : null)}
              onChange={p.onChange}
              onRemove={p.onRemove}
              onOpenThread={p.onOpenThread}
            />
          </Fragment>
        );
      })}
      {p.hasNewer && (
        <div className="load-older">{p.loadingNewer ? 'Loading newer messages…' : <button className="btn ghost sm" onClick={p.onLoadNewer}>Load newer messages</button>}</div>
      )}
      {!p.hasNewer && p.footer}
    </div>
    </LightboxProvider>
  );
}
