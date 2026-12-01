import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { buildSidebar, matchShortcut, stepConversation } from '@huddle/shared';
import { useWorkspace } from '../../state/workspace';
import { usePeople } from '../../state/people';

export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** True while the person is typing in a non-empty field (plain keys and Alt+arrows belong to it). */
function typingIn(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el.value.length > 0;
  return (el as HTMLElement).isContentEditable && !!el.textContent?.length;
}

const REGIONS = [
  { root: '.sidebar', target: '.sidebar .side-item.active, .sidebar .side-item' },
  { root: '#main .msg-list, #main .page-body', target: '#main .msg-list, #main .page-body' },
  { root: '#main .composer', target: '#main .composer textarea, #main .composer [contenteditable="true"]' },
];

/** F6 / Shift+F6: sidebar → messages → composer (Slack-style focus regions). */
function cycleFocus(back: boolean) {
  const active = document.activeElement;
  const present = REGIONS.filter((r) => document.querySelector(r.target));
  if (!present.length) return;
  const cur = present.findIndex((r) => active && [...document.querySelectorAll(r.root)].some((el) => el.contains(active)));
  const next = present[(cur + (back ? -1 : 1) + present.length * 2) % present.length] ?? present[0];
  const el = document.querySelector<HTMLElement>(next.target);
  if (!el) return;
  if (el.tabIndex < 0 && !(el instanceof HTMLTextAreaElement) && !el.isContentEditable && !el.matches('a,button')) el.tabIndex = -1;
  el.focus();
}

/** Cmd/Ctrl+Shift+\: open the reaction picker on the newest message in the open conversation. */
function reactToLast() {
  const msgs = document.querySelectorAll<HTMLElement>('#main .msg-list .msg');
  for (let i = msgs.length - 1; i >= 0; i--) {
    const btn = msgs[i].querySelector<HTMLButtonElement>('.msg-actions button[aria-label="Add reaction"]');
    if (btn) {
      btn.click();
      return;
    }
  }
}

/**
 * chan: global keyboard shortcuts (the registry is `SHORTCUTS` in shared, also listed in the
 * shortcuts dialog). Cmd/Ctrl+K and Cmd/Ctrl+/ are bound where they live (switcher, top bar).
 */
export function GlobalShortcuts() {
  const { wid, channels, channelLabel, activeChannelId } = useWorkspace();
  const { sidebar } = usePeople();
  const nav = useNavigate();
  const state = useRef({ channels, channelLabel, activeChannelId, sidebar });
  state.current = { channels, channelLabel, activeChannelId, sidebar };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const action = matchShortcut(e, IS_MAC, typingIn(document.activeElement));
      if (!action || action === 'switcher' || action === 'help') return;
      // Dialogs own the keyboard while open.
      if (document.querySelector('.modal-backdrop') && action !== 'focusRegion') return;
      e.preventDefault();
      const go = (p: string) => nav(`/w/${wid}/${p}`);
      switch (action) {
        case 'unreads':
          return go('unreads');
        case 'threads':
          return go('threads');
        case 'dms':
          return go('dms');
        case 'activity':
          return go('activity');
        case 'focusRegion':
          return cycleFocus(e.shiftKey);
        case 'reactLast':
          return reactToLast();
        case 'back':
          return nav(-1);
        case 'forward':
          return nav(1);
        case 'browse':
          return go('browse');
        default: {
          const s = state.current;
          const groups = buildSidebar(s.channels, s.sidebar, { label: s.channelLabel, keepId: s.activeChannelId });
          const order = groups.filter((g) => !g.collapsed).flatMap((g) => g.channels);
          const dir = action === 'prevChannel' || action === 'prevUnread' ? -1 : 1;
          const id = stepConversation(order, s.activeChannelId, dir, action === 'prevUnread' || action === 'nextUnread');
          if (id) go(`c/${id}`);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [nav, wid]);
  return null;
}
