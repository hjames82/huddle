import { Fragment, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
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
  /** Changing this key resets scroll to the bottom (e.g. switching channels). */
  resetKey: string;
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

  function onScroll() {
    const el = ref.current!;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    prevHeight.current = el.scrollHeight;
    if (el.scrollTop < 120 && p.hasMore && !p.loadingOlder) p.onLoadOlder();
  }

  // Clicking an image opens a viewer that can step through every image in this list.
  const images = useMemo(() => imagesOf(p.messages), [p.messages]);

  let lastDay = '';
  return (
    <LightboxProvider images={images}>
    <div className="msg-list" ref={ref} onScroll={onScroll}>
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
          !newDay && !!prev && prev.userId === m.userId && new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() < GROUP_MS && !(prev.replyCount > 0 && !p.inThread);
        return (
          <Fragment key={m.id}>
            {newDay && (
              <div className="day-divider" role="separator">
                <span>{dayLabel(m.createdAt)}</span>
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
    </div>
    </LightboxProvider>
  );
}
