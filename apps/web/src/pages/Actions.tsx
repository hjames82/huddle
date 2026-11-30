import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { formatWhen, mergeMessage, progressLabel, type ActionListItem, type Message } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useSocketEvent } from '../state/socket';
import { useOnReconnect } from '../lib/useReconnect';
import { Avatar } from '../components/Avatar';
import { Body } from '../components/Body';
import { ChannelGlyph } from '../components/shell/ChannelGlyph';
import { SplitView, useConversationPath } from '../components/shell/SplitView';
import { listTime } from '../lib/time';
import { Empty } from '../components/Empty';
import { Tabs } from '../components/ui/Tabs';
import { Icon } from '../components/ui/Icon';
import { PageHead } from './PageHead';

type Tab = 'assigned' | 'waiting';

const touches = (m: Message, me: string) => !!m.intent && (m.userId === me || m.intent.targets.some((t) => t.userId === me));

/** Open items assigned to me (sidebar count); refreshes when a tagged message involving me changes. */
export function useAssignedCount() {
  const { wid, me } = useWorkspace();
  const [count, setCount] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const load = useCallback(() => {
    api.assignedToMe(wid).then((r) => setCount(r.items.length), () => {});
  }, [wid]);
  const soon = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(load, 400);
  };
  useEffect(load, [load]);
  useOnReconnect(load);
  useSocketEvent('message.created', ({ message }) => message.workspaceId === wid && touches(message, me.userId) && soon());
  useSocketEvent('message.updated', ({ message }) => message.workspaceId === wid && touches(message, me.userId) && soon());
  useSocketEvent('message.deleted', ({ workspaceId }) => workspaceId === wid && soon());
  return count;
}

/** "Assigned to me" and "Waiting on others": action items and replies, across every conversation. */
export function ActionsPage() {
  const { wid, me, channels, channelLabel, memberMap } = useWorkspace();
  const nav = useNavigate();
  const loc = useLocation();
  const convoPath = useConversationPath();
  const openMid = /\/actions\/c\/[^/]+\/m\/([^/?]+)/.exec(loc.pathname)?.[1] ?? null;
  const [params, setParams] = useSearchParams();
  const tab: Tab = params.get('tab') === 'waiting' ? 'waiting' : 'assigned';
  const [lists, setLists] = useState<Record<Tab, ActionListItem[] | null>>({ assigned: null, waiting: null });
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [a, w] = await Promise.all([api.assignedToMe(wid), api.waitingOnOthers(wid)]);
      setLists({ assigned: a.items, waiting: w.items });
      setErr(null);
    } catch (e) {
      setErr(errMsg(e));
    }
  }, [wid]);
  useEffect(() => {
    load();
  }, [load]);
  useOnReconnect(load);

  const patch = (m: Message) =>
    setLists((l) => ({
      assigned: l.assigned?.map((i) => (i.message.id === m.id ? { ...i, message: mergeMessage(i.message, m) } : i)) ?? null,
      waiting: l.waiting?.map((i) => (i.message.id === m.id ? { ...i, message: mergeMessage(i.message, m) } : i)) ?? null,
    }));
  useSocketEvent('message.updated', ({ message }) => message.workspaceId === wid && patch(message));
  // New items for me show up without a reload.
  useSocketEvent('message.created', ({ message }) => message.workspaceId === wid && touches(message, me.userId) && load());
  useSocketEvent('message.deleted', ({ messageId }) =>
    setLists((l) => ({ assigned: l.assigned?.filter((i) => i.message.id !== messageId) ?? null, waiting: l.waiting?.filter((i) => i.message.id !== messageId) ?? null })),
  );

  const chipOf = (i: ActionListItem) => {
    const who = tab === 'waiting' ? (i.kind === 'action' ? 'Action' : 'Waiting for replies') : i.kind === 'action' ? 'Action' : 'Needs reply';
    const due = i.dueAt ? ` · ${i.overdue ? 'overdue' : 'due'} ${formatWhen(i.dueAt).replace(/ at .*$/, '').toLowerCase()}` : '';
    return `${who}${due}`;
  };

  const items = lists[tab];
  const open = (m: Message) => nav(convoPath(`c/${m.channelId}/m/${m.id}${m.parentId ? `?thread=${m.parentId}` : ''}`));
  return (
    <SplitView page="actions" label="Actions" emptyIcon="checkCircle" emptyTitle="Actions" emptyText="Pick an item to see it in its conversation, tick it off or reply.">
    <div className="pane page">
      <PageHead title="Actions" icon="checkCircle" />
      <div className="page-sub">
        <Tabs<Tab>
          label="Action items"
          value={tab}
          onChange={(v) => setParams(v === 'assigned' ? {} : { tab: v }, { replace: true })}
          items={[
            { id: 'assigned', label: 'Assigned to me', icon: 'flag', count: lists.assigned?.filter((i) => !i.message.intent?.targets.find((t) => t.userId === me.userId)?.doneAt).length },
            { id: 'waiting', label: 'Waiting on others', icon: 'clock', count: lists.waiting?.length },
          ]}
        />
      </div>
      <div className="page-body flush">
        {err && <p className="form-error inset">{err}</p>}
        {!items ? (
          !err && <p className="muted inset">Loading…</p>
        ) : items.length === 0 ? (
          tab === 'assigned' ? (
            <Empty icon="checkCircle" title="Nothing assigned to you">
              When someone tags a message “Action needed” and assigns you, or asks for your reply, it shows up here.
            </Empty>
          ) : (
            <Empty icon="clock" title="You're not waiting on anyone">
              Tag a message “Action needed” or “Needs reply” to keep track of who still has to respond.
            </Empty>
          )
        ) : (
            <ul className="list-rows" aria-label="Action items">
              {items.map((i) => {
                const c = channels.find((x) => x.id === i.message.channelId);
                const place = c ? channelLabel(c) : i.channelName;
                const author = memberMap.get(i.message.userId);
                const done = !!i.message.intent?.targets.find((t) => t.userId === me.userId)?.doneAt;
                return (
                  <li key={i.message.id}>
                    <button type="button" className={`list-row action-row ${openMid === i.message.id ? 'open' : ''} ${done ? 'done' : ''}`} aria-current={openMid === i.message.id ? 'true' : undefined} onClick={() => open(i.message)}>
                      <span className="list-row-lead">
                        {c ? <ChannelGlyph channel={c} size={36} tile presence /> : <Avatar name={author?.displayName ?? '?'} url={author?.avatarUrl} id={i.message.userId} size={36} />}
                      </span>
                      <span className="list-row-main">
                        <span className="list-row-line">
                          <b className="list-row-title">{place}</b>
                          <span className={`chip ${i.kind === 'action' ? 'hot' : 'accent'} ${i.overdue ? 'overdue' : ''}`}>{chipOf(i)}</span>
                          <span className="grow" />
                          <time className="list-row-time">{listTime(i.message.createdAt)}</time>
                        </span>
                        <span className="list-row-text strong">
                          {author?.displayName.split(/\s+/)[0] ?? 'Someone'}: <Body body={i.message.body || '(attachment)'} inert />
                        </span>
                        {i.message.intent && i.message.intent.targets.length > 0 && (
                          <span className="list-row-foot">
                            {done && <Icon name="checkCircle" size={13} />}
                            <span>{progressLabel(i.message.intent)}</span>
                            {i.message.parentId && <span className="muted">· in a thread</span>}
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
        )}
      </div>
    </div>
    </SplitView>
  );
}
