import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { UnreadGroup } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useSocketEvent } from '../state/socket';
import { Body } from '../components/Body';
import { SplitView, useConversationPath } from '../components/shell/SplitView';
import { listTime } from '../lib/time';
import { Empty } from '../components/Empty';
import { ChannelGlyph } from '../components/shell/ChannelGlyph';
import { Icon } from '../components/ui/Icon';
import { useToast } from '../components/ui/Toast';
import { PageHead } from './PageHead';

/**
 * chan: "All unreads" — unread messages in every conversation you're in (not muted), grouped by
 * conversation, newest activity first. ↑/↓ (or j/k) move between conversations, Enter opens one,
 * M (or Esc) marks it read.
 */
export function AllUnreadsPage() {
  const { wid, channelLabel, memberMap } = useWorkspace();
  const nav = useNavigate();
  const loc = useLocation();
  const convoPath = useConversationPath();
  const openId = /\/unreads\/c\/([^/?]+)/.exec(loc.pathname)?.[1] ?? null;
  const openRef = useRef(openId);
  openRef.current = openId;
  const open = (cid: string) => nav(convoPath(`c/${cid}`));
  const toast = useToast();
  const [groups, setGroups] = useState<UnreadGroup[] | null>(null);
  const [fresh, setFresh] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const refs = useRef<(HTMLElement | null)[]>([]);

  // scale: a page of conversations at a time; "Show more" fetches the next.
  const [cursor, setCursor] = useState<string | null>(null);
  const load = useCallback(() => {
    setFresh(false);
    api.unreadsPage(wid, { limit: 20 }).then((r) => (setGroups(r.groups), setCursor(r.nextCursor)), (e) => setErr(errMsg(e)));
  }, [wid]);
  const loadMore = () =>
    cursor &&
    api.unreadsPage(wid, { limit: 20, cursor }).then(
      (r) => (setGroups((l) => [...(l ?? []), ...r.groups.filter((g) => !l?.some((x) => x.channel.id === g.channel.id))]), setCursor(r.nextCursor)),
      (e) => setErr(errMsg(e)),
    );
  useEffect(load, [load]);

  // New messages arrive: offer to refresh rather than shifting the list under the reader.
  useSocketEvent('message.created', ({ message }) => {
    if (message.workspaceId === wid) setFresh(true);
  });
  useSocketEvent('channel.read', ({ workspaceId, channelId }) => {
    // The conversation you're reading beside the list stays in it until you move on.
    if (workspaceId === wid && channelId !== openRef.current) setGroups((l) => l?.filter((g) => g.channel.id !== channelId) ?? l);
  });

  async function markRead(cid: string, focusNext = false) {
    const i = groups?.findIndex((g) => g.channel.id === cid) ?? -1;
    try {
      await api.markRead(wid, cid);
      setGroups((l) => l?.filter((g) => g.channel.id !== cid) ?? l);
      if (focusNext) requestAnimationFrame(() => refs.current[Math.max(0, Math.min(i, (groups?.length ?? 1) - 2))]?.focus());
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  }
  async function markAll() {
    try {
      await Promise.all((groups ?? []).map((g) => api.markRead(wid, g.channel.id)));
      setGroups([]);
      toast('All caught up', 'success');
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  }

  function onKey(e: KeyboardEvent<HTMLElement>, i: number, g: UnreadGroup) {
    if (e.target !== e.currentTarget) return; // keys inside a message (menus, editing) are theirs
    const k = e.key;
    if (k === 'ArrowDown' || k === 'j') refs.current[i + 1]?.focus();
    else if (k === 'ArrowUp' || k === 'k') refs.current[i - 1]?.focus();
    else if (k === 'Enter') open(g.channel.id);
    else if (k === 'm' || k === 'M' || (k === 'Escape' && !e.shiftKey)) void markRead(g.channel.id, true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  const total = groups?.reduce((n, g) => n + g.unreadCount, 0) ?? 0;
  return (
    <SplitView page="unreads" label="All unreads" emptyIcon="unread" emptyTitle="All unreads" emptyText="Pick a conversation to catch up on it here. Press M to mark one read.">
    <div className="pane page all-unreads">
      <PageHead title="All unreads" icon="unread">
        {fresh && (
          <button type="button" className="btn sm" onClick={load}>
            <Icon name="refresh" size={14} /> New messages
          </button>
        )}
        {!!groups?.length && (
          <button type="button" className="btn sm" onClick={markAll}>
            <Icon name="check" size={14} /> Mark all as read
          </button>
        )}
      </PageHead>
      {err && <div className="error-box inset">{err}</div>}
      <div className="page-body flush">
        {groups === null ? (
          <p className="muted inset">Loading…</p>
        ) : groups.length === 0 ? (
          <Empty icon="checkCircle" title="You’re all caught up">
            Unread messages from your channels and direct messages collect here. Muted conversations are left out.
          </Empty>
        ) : (
          <>
            <p className="hint unreads-hint">
              {total} unread in {groups.length} {groups.length === 1 ? 'conversation' : 'conversations'} · <kbd>↑</kbd> <kbd>↓</kbd> to move, <kbd>Enter</kbd> open, <kbd>M</kbd> mark read
            </p>
            <ul className="list-rows" aria-label="Unread conversations">
            {groups.map((g, i) => {
              const label = channelLabel(g.channel);
              const isChannel = g.channel.kind === 'public' || g.channel.kind === 'private';
              const latest = g.messages.slice(-2);
              return (
                <li key={g.channel.id} className="list-row-wrap">
                  <section
                    ref={(el) => void (refs.current[i] = el)}
                    className={`list-row unread-row ${openId === g.channel.id ? 'open' : ''}`}
                    tabIndex={0}
                    role="button"
                    aria-current={openId === g.channel.id ? 'true' : undefined}
                    aria-label={`${isChannel ? '#' : ''}${label}, ${g.unreadCount} unread`}
                    onKeyDown={(e) => onKey(e, i, g)}
                    onClick={() => open(g.channel.id)}
                  >
                    <span className="list-row-lead">
                      <ChannelGlyph channel={g.channel} size={36} tile presence />
                    </span>
                    <span className="list-row-main">
                      <span className="list-row-line">
                        <b className="list-row-title">{label}</b>
                        <span className="chip hot">{g.unreadCount} new</span>
                        <span className="grow" />
                        {latest.at(-1) && <time className="list-row-time">{listTime(latest.at(-1)!.createdAt)}</time>}
                      </span>
                      {latest.map((m) => (
                        <span key={m.id} className="list-row-text">
                          <b>{memberMap.get(m.userId)?.displayName.split(/\s+/)[0] ?? m.app?.name ?? 'Someone'}:</b> <Body body={m.body || '(attachment)'} inert />
                        </span>
                      ))}
                    </span>
                    <span className="list-row-actions">
                      <button
                        type="button"
                        className="icon-btn sm"
                        aria-label={`Mark ${label} as read`}
                        data-tooltip="Mark as read (M)"
                        onClick={(e) => {
                          e.stopPropagation();
                          void markRead(g.channel.id, true);
                        }}
                      >
                        <Icon name="check" size={16} />
                      </button>
                    </span>
                  </section>
                </li>
              );
            })}
            </ul>
            {cursor && (
              <div className="load-older">
                <button type="button" className="btn ghost sm" onClick={() => void loadMore()}>
                  Show more conversations
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
    </SplitView>
  );
}
