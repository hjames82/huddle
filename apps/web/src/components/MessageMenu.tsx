import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { permalinkUrl, type Message } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { ShareModal } from './ShareModal';

/** Lets the view that owns a message list react to "Mark unread" (move its divider, stop auto-read). */
interface MenuHandlers {
  onMarkUnread?: (m: Message, lastReadAt: string) => void;
  /** 'thread' inside a thread panel, 'channel' in a channel timeline. */
  scope?: 'channel' | 'thread';
}
const Ctx = createContext<MenuHandlers>({});
export function MessageMenuProvider({ value, children }: { value: MenuHandlers; children: ReactNode }) {
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for browsers without async clipboard access.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

/** The "⋯ More actions" menu on a message: copy link, share, mark unread. */
export function MessageMenu({ m, interactive }: { m: Message; interactive: boolean }) {
  const { wid } = useWorkspace();
  const handlers = useContext(Ctx);
  const [open, setOpen] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const wrap = useRef<HTMLSpanElement>(null);
  const first = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    first.current?.focus();
    const close = (e: MouseEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  function done(msg: string) {
    setNote(msg);
    window.setTimeout(() => {
      setNote(null);
      setOpen(false);
    }, 900);
  }

  async function copyLink() {
    const ok = await copyText(permalinkUrl(window.location.origin, m));
    done(ok ? 'Link copied' : 'Could not copy');
  }
  async function markUnread() {
    try {
      const scope = handlers.scope ?? (m.parentId && !m.alsoInChannel ? 'thread' : 'channel');
      const r = await api.markUnreadFrom(wid, m.id, scope);
      handlers.onMarkUnread?.(m, r.lastReadAt);
      done('Marked unread');
    } catch (e) {
      done(errMsg(e));
    }
  }

  return (
    <span className="picker-wrap" ref={wrap}>
      <button
        className="icon-btn sm"
        title="More actions"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        ⋯
      </button>
      {open && (
        <div
          className="msg-menu"
          role="menu"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            }
          }}
        >
          {note ? (
            <div className="msg-menu-note" role="status">
              {note}
            </div>
          ) : (
            <>
              <button role="menuitem" ref={first} onClick={copyLink}>
                Copy link
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  setSharing(true);
                }}
              >
                Share message…
              </button>
              {interactive && (
                <button role="menuitem" onClick={markUnread}>
                  Mark unread
                </button>
              )}
            </>
          )}
        </div>
      )}
      {sharing &&
        createPortal(
          // The toolbar hides when the pointer leaves the message, so the dialog lives on <body>;
          // stop its events from reaching click handlers around the message (e.g. search results).
          <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <ShareModal message={m} onClose={() => setSharing(false)} />
          </div>,
          document.body,
        )}
    </span>
  );
}
