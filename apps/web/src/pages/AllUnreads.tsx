import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { mergeMessage, type UnreadGroup } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useSocketEvent } from '../state/socket';
import { MessageItem } from '../components/MessageItem';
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
  const { wid, channelLabel } = useWorkspace();
  const nav = useNavigate();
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
    if (workspaceId === wid) setGroups((l) => l?.filter((g) => g.channel.id !== channelId) ?? l);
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
    else if (k === 'Enter') nav(`/w/${wid}/c/${g.channel.id}`);
    else if (k === 'm' || k === 'M' || (k === 'Escape' && !e.shiftKey)) void markRead(g.channel.id, true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  const total = groups?.reduce((n, g) => n + g.unreadCount, 0) ?? 0;
  return (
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
      <div className="page-body">
        {groups === null ? (
          <p className="muted">Loading…</p>
        ) : groups.length === 0 ? (
          <Empty icon="checkCircle" title="You’re all caught up">
            Unread messages from your channels and direct messages collect here. Muted conversations are left out.
          </Empty>
        ) : (
          <>
            <p className="hint unreads-hint">
              {total} unread in {groups.length} {groups.length === 1 ? 'conversation' : 'conversations'} · <kbd>↑</kbd> <kbd>↓</kbd> to move, <kbd>Enter</kbd> to open, <kbd>M</kbd> to mark read
            </p>
            {groups.map((g, i) => {
              const label = channelLabel(g.channel);
              const isChannel = g.channel.kind === 'public' || g.channel.kind === 'private';
              return (
                <section
                  key={g.channel.id}
                  ref={(el) => void (refs.current[i] = el)}
                  className="unread-group"
                  tabIndex={0}
                  aria-label={`${isChannel ? '#' : ''}${label}, ${g.unreadCount} unread`}
                  onKeyDown={(e) => onKey(e, i, g)}
                >
                  <header className="unread-group-head">
                    <button type="button" className="unread-group-title" onClick={() => nav(`/w/${wid}/c/${g.channel.id}`)}>
                      <ChannelGlyph channel={g.channel} size={18} />
                      <b>{label}</b>
                    </button>
                    <span className="muted small">
                      {g.unreadCount} {g.unreadCount === 1 ? 'new message' : 'new messages'}
                      {g.unreadCount > g.messages.length ? ` · showing the latest ${g.messages.length}` : ''}
                    </span>
                    <div className="grow" />
                    <button type="button" className="btn sm" onClick={() => void markRead(g.channel.id, true)}>
                      <Icon name="check" size={14} /> Mark as read
                    </button>
                  </header>
                  <div className="unread-group-body">
                    {g.messages.map((m, j) => (
                      <MessageItem
                        key={m.id}
                        message={m}
                        compact={j > 0 && g.messages[j - 1].userId === m.userId && +new Date(m.createdAt) - +new Date(g.messages[j - 1].createdAt) < 5 * 60_000}
                        interactive={!g.channel.isArchived}
                        onChange={(x) => setGroups((l) => l?.map((y) => (y.channel.id === g.channel.id ? { ...y, messages: y.messages.map((z) => (z.id === x.id ? mergeMessage(z, x) : z)) } : y)) ?? l)}
                        onRemove={(id) => setGroups((l) => l?.map((y) => (y.channel.id === g.channel.id ? { ...y, messages: y.messages.filter((z) => z.id !== id) } : y)) ?? l)}
                        onOpenThread={(x) => nav(`/w/${wid}/c/${g.channel.id}?thread=${x.id}`)}
                      />
                    ))}
                  </div>
                </section>
              );
            })}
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
  );
}
