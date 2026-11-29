import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { formatWhen, mergeMessage, type ActionListItem, type Message } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useSocketEvent } from '../state/socket';
import { useOnReconnect } from '../lib/useReconnect';
import { MessageItem } from '../components/MessageItem';
import { Empty } from '../components/Empty';
import { Tabs } from '../components/ui/Tabs';
import { PageHead } from './Discover';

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
  const { wid, me, channels, channelLabel } = useWorkspace();
  const nav = useNavigate();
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

  const where = (i: ActionListItem) => {
    const c = channels.find((x) => x.id === i.message.channelId);
    const label = c ? (c.kind === 'dm' || c.kind === 'group_dm' ? channelLabel(c) : `#${c.name}`) : `#${i.channelName}`;
    const who = tab === 'waiting' ? (i.kind === 'action' ? 'Action needed' : 'Waiting for replies') : i.kind === 'action' ? 'Assigned to you' : 'Waiting for your reply';
    const due = i.dueAt ? ` · ${i.overdue ? 'Overdue' : 'Due'} ${formatWhen(i.dueAt).replace(/ at .*$/, '')}` : '';
    return `${who} · ${label}${i.message.parentId ? ' · in a thread' : ''}${due}`;
  };

  const items = lists[tab];
  const open = (m: Message) => nav(`/w/${wid}/c/${m.channelId}/m/${m.id}${m.parentId ? `?thread=${m.parentId}` : ''}`);
  return (
    <div className="pane page">
      <PageHead title="Action items" icon="checkCircle" />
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
      <div className="page-body">
        {err && <p className="form-error">{err}</p>}
        {!items ? (
          !err && <p className="muted">Loading…</p>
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
            <div className="result-list">
              {items.map((i) => (
                <div
                  key={i.message.id}
                  className="result"
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest('button,a,input,label')) return;
                    open(i.message);
                  }}
                >
                  <MessageItem
                    message={i.message}
                    context={where(i)}
                    interactive
                    onChange={patch}
                    onRemove={() => {}}
                    onOpenThread={(x) => nav(`/w/${wid}/c/${x.channelId}?thread=${x.id}`)}
                  />
                </div>
              ))}
            </div>
        )}
      </div>
    </div>
  );
}
