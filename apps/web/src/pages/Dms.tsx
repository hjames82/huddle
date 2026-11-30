import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { canStartDirectMessage, type Message } from '@huddle/shared';
import { api } from '../lib/api';
import { decodeMentions } from '../lib/mentions';
import { listTime } from '../lib/time';
import { useWorkspace } from '../state/workspace';
import { usePeople } from '../state/people';
import { useShell } from '../state/shell';
import { useSocketEvent } from '../state/socket';
import { ChannelGlyph } from '../components/shell/ChannelGlyph';
import { Empty } from '../components/Empty';
import { Icon } from '../components/ui/Icon';
import { PageHead } from './PageHead';

/** Plain one-line preview of a message body (mentions as names, markup stripped). */
function preview(m: Message, members: Parameters<typeof decodeMentions>[1], groups: Parameters<typeof decodeMentions>[2]) {
  const text = decodeMentions(m.body, members, groups)
    .text.replace(/<#[0-9a-f-]{36}\|?([^>]*)>/g, '#$1')
    .replace(/```[\s\S]*?```/g, '[code]')
    .replace(/[*_~`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text) return text;
  return m.attachments.length ? `Shared ${m.attachments.length === 1 ? 'a file' : `${m.attachments.length} files`}` : '';
}

/** Direct messages: every DM and group DM, newest first, with the last message. */
export function DmsPage() {
  const { wid, me, workspace, channels, channelLabel, memberMap } = useWorkspace();
  const { groupMap, sidebar } = usePeople();
  const { openDialog } = useShell();
  const nav = useNavigate();
  const [last, setLast] = useState<Map<string, Message | null>>(new Map());
  const [q, setQ] = useState('');

  const dms = useMemo(
    () =>
      channels
        .filter((c) => c.kind === 'dm' || c.kind === 'group_dm')
        .sort((a, b) => (sidebar.lastActivity[b.id] ?? b.createdAt).localeCompare(sidebar.lastActivity[a.id] ?? a.createdAt)),
    [channels, sidebar.lastActivity],
  );
  const ids = dms.slice(0, 40).map((c) => c.id).join(',');

  useEffect(() => {
    let live = true;
    Promise.all(
      dms.slice(0, 40).map((c) =>
        api
          .listMessages(wid, c.id, { limit: 1 })
          .then((r) => [c.id, r.messages.at(-1) ?? null] as const)
          .catch(() => [c.id, null] as const),
      ),
    ).then((rows) => live && setLast(new Map(rows)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wid, ids]);

  useSocketEvent('message.created', ({ message }) => {
    if (message.parentId && !message.alsoInChannel) return;
    setLast((m) => (m.has(message.channelId) ? new Map(m).set(message.channelId, message) : m));
  });

  const shown = dms.filter((c) => !q || channelLabel(c).toLowerCase().includes(q.toLowerCase()));
  const canDm = canStartDirectMessage(me.role, workspace.settings);

  return (
    <div className="pane page">
      <PageHead title="Direct messages">
        {canDm && (
          <button type="button" className="btn sm primary" onClick={() => openDialog('dm')}>
            <Icon name="compose" size={14} /> New message
          </button>
        )}
      </PageHead>
      <div className="page-filter">
        <label className="input-with-icon">
          <Icon name="search" size={14} />
          <span className="sr-only">Find a DM</span>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a DM" />
        </label>
      </div>
      <div className="page-body flush">
        {shown.length === 0 ? (
          <Empty icon="message" title={q ? 'No conversations match' : 'No direct messages yet'} action={canDm && !q ? <button className="btn primary" onClick={() => openDialog('dm')}>Message someone</button> : undefined}>
            {q ? 'Try another name.' : 'Direct messages are private conversations with one or more people.'}
          </Empty>
        ) : (
          <ul className="dm-list">
            {shown.map((c) => {
              const m = last.get(c.id);
              const unread = (c.unreadCount ?? 0) > 0 && !c.muted;
              const author = m ? (m.userId === me.userId ? 'You' : memberMap.get(m.userId)?.displayName.split(' ')[0]) : null;
              const label = channelLabel(c);
              return (
                <li key={c.id}>
                  <button type="button" className={`dm-row ${unread ? 'unread' : ''}`} onClick={() => nav(`/w/${wid}/c/${c.id}`)}>
                    <ChannelGlyph channel={c} size={34} presence />
                    <span className="dm-main">
                      <span className="dm-top">
                        <span className="dm-name">{label}</span>
                        {m && <time className="dm-time">{listTime(m.createdAt)}</time>}
                      </span>
                      <span className="dm-preview">
                        {m === undefined ? '…' : m ? (
                          <>
                            {author && c.kind === 'group_dm' ? `${author}: ` : author === 'You' ? 'You: ' : ''}
                            {preview(m, memberMap, groupMap)}
                          </>
                        ) : (
                          'No messages yet'
                        )}
                      </span>
                    </span>
                    {(c.mentionCount ?? 0) > 0 && !c.muted && <span className="badge">{c.mentionCount}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
