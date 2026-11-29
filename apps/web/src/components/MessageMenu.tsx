import { createContext, useContext, type ReactNode } from 'react';
import { permalinkUrl, type Message } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useToast } from './ui/Toast';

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

/** "Copy link" and "Mark unread" for a message's More menu. */
export function useMessageLinkActions() {
  const { wid } = useWorkspace();
  const handlers = useContext(Ctx);
  const toast = useToast();
  return {
    async copyLink(m: Message) {
      const ok = await copyText(permalinkUrl(window.location.origin, m));
      toast(ok ? 'Link copied' : 'Could not copy the link', ok ? 'success' : 'error');
    },
    async markUnread(m: Message) {
      try {
        const scope = handlers.scope ?? (m.parentId && !m.alsoInChannel ? 'thread' : 'channel');
        const r = await api.markUnreadFrom(wid, m.id, scope);
        handlers.onMarkUnread?.(m, r.lastReadAt);
        toast('Marked unread');
      } catch (e) {
        toast(errMsg(e), 'error');
      }
    },
  };
}
