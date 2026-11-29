import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  canManageChannel,
  canPostInChannel,
  firstUnreadId,
  inChannelTimeline,
  isAdmin,
  permalinkPath,
  type Channel,
  type Message,
  type NotifyLevel,
} from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useSocketEvent } from '../state/socket';
import { MessageList } from '../components/MessageList';
import { Composer } from '../components/Composer';
import { ThreadPanel } from '../components/ThreadPanel';
import { TypingLine } from '../components/TypingLine';
import { Modal } from '../components/Modal';
import { MessageItem } from '../components/MessageItem';
import { Avatar } from '../components/Avatar';
import { Empty } from '../components/Empty';
import { WelcomeCard } from '../components/WelcomeCard';
import { Toggle } from '../components/Toggle';
import { MessageMenuProvider } from '../components/MessageMenu';
import { UnreadBanner } from '../components/UnreadBanner';
import { useChannelMessages } from '../state/useChannelMessages';
import { useMarkAllRead } from '../lib/useMarkAllRead';
import { EphemeralNotes } from '../components/CommandBits';
import { LocalTime } from '../components/LocalTime';
import { usePeople } from '../state/people';

export function ChannelView() {
  const { cid = '', mid } = useParams();
  const [params, setParams] = useSearchParams();
  const threadId = params.get('thread');
  const threadFocus = params.get('focus');
  const nav = useNavigate();
  const ws = useWorkspace();
  const { wid, me, workspace, setActiveChannelId, markRead, channelLabel, memberMap, online, channels } = ws;
  const [channel, setChannel] = useState<Channel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [modal, setModal] = useState<'details' | 'pins' | null>(null);
  const readTimer = useRef<number | undefined>(undefined);
  const history = useChannelMessages(wid, cid, mid ?? null);
  const { messages, setMessages, hasMore, loadingOlder, loadOlder } = history;
  /** Message to scroll to: the permalink target, or its thread's root for replies. */
  const [focusId, setFocusId] = useState<string | null>(null);
  /** Snapshot of where you'd read up to when you opened the channel ("New" line + banner). */
  const [unread, setUnread] = useState<{ since: string; count: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  /** After "Mark unread", stop auto-marking this channel read until you leave it. */
  const holdRead = useRef(false);
  const markAllRead = useMarkAllRead();
  const readNow = useCallback(() => {
    if (!holdRead.current) markRead(cid);
  }, [cid, markRead]);
  const flash = useCallback((text: string) => {
    setToast(text);
    window.setTimeout(() => setToast((t) => (t === text ? null : t)), 2200);
  }, []);

  // Keep channel metadata in sync with the sidebar copy (realtime updates land there).
  const sidebarCopy = channels.find((c) => c.id === cid);
  useEffect(() => {
    if (sidebarCopy) setChannel((c) => (c && c.id === sidebarCopy.id ? { ...c, ...sidebarCopy } : c));
  }, [sidebarCopy]);

  useEffect(() => {
    let live = true;
    setChannel(null);
    setError(null);
    setEditingId(null);
    setUnread(null);
    holdRead.current = false;
    setActiveChannelId(cid);
    api
      .getChannel(wid, cid)
      .then((c) => {
        if (!live) return;
        setChannel(c.channel);
        if (!c.channel.isMember) return;
        if ((c.channel.unreadCount ?? 0) > 0 && c.channel.lastReadAt) setUnread({ since: c.channel.lastReadAt, count: c.channel.unreadCount ?? 0 });
        markRead(cid);
      })
      .catch((e) => live && setError(errMsg(e)));
    return () => {
      live = false;
      setActiveChannelId(null);
    };
  }, [wid, cid, setActiveChannelId, markRead]);

  // Permalinks: find the target; replies open their thread focused on the reply.
  useEffect(() => {
    setFocusId(mid ?? null);
    if (!mid) return;
    let live = true;
    api
      .getMessage(wid, mid)
      .then(({ message }) => {
        if (!live) return;
        if (message.channelId !== cid) nav(permalinkPath(wid, message.channelId, message.id), { replace: true });
        else if (message.parentId && !message.alsoInChannel) {
          setFocusId(message.parentId);
          setParams({ thread: message.parentId, focus: message.id }, { replace: true });
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [wid, cid, mid]); // eslint-disable-line react-hooks/exhaustive-deps

  // Mark read again when returning to the tab.
  useEffect(() => {
    const f = () => !document.hidden && channel?.isMember && readNow();
    document.addEventListener('visibilitychange', f);
    return () => document.removeEventListener('visibilitychange', f);
  }, [channel?.isMember, readNow]);

  useSocketEvent('message.created', ({ message }) => {
    if (message.channelId !== cid || !inChannelTimeline(message)) return;
    if (!document.hidden && channel?.isMember) {
      window.clearTimeout(readTimer.current);
      readTimer.current = window.setTimeout(readNow, 800);
    }
  });

  /** Esc / "Mark as read": catch up on this channel and drop the "New" line. */
  const catchUp = useCallback(() => {
    holdRead.current = false;
    setUnread(null);
    markRead(cid);
  }, [cid, markRead]);

  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      // Esc belongs to whatever is open first: dialogs, menus, edits.
      if (document.querySelector('.modal-backdrop, .mention-menu, .msg.editing, .msg-menu, .emoji-picker')) return;
      if (e.shiftKey) {
        setUnread(null);
        holdRead.current = false;
        markAllRead()
          .then(() => flash('All conversations marked as read'))
          .catch(() => flash('Could not mark everything read'));
      } else if (channel?.isMember) {
        catchUp();
        flash('Marked as read');
      }
    };
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [channel?.isMember, catchUp, markAllRead, flash]);

  const openThread = (m: Message) => setParams({ thread: m.id });
  const closeThread = () => setParams({});
  // Only place the "New" line once the history reaches back far enough to know where it goes.
  const covered = !!unread && (!hasMore || (!!messages[0] && messages[0].createdAt <= unread.since));
  const dividerId = unread && covered ? firstUnreadId(messages, unread.since, me.userId) : null;

  if (error && !channel)
    return (
      <div className="pane">
        <Empty icon="🔒" title="Can't open this conversation" action={<button className="btn" onClick={() => nav(`/w/${wid}`)}>Go home</button>}>
          {error}
        </Empty>
      </div>
    );
  if (!channel) return <div className="pane loading">Loading…</div>;

  const isChannel = channel.kind === 'public' || channel.kind === 'private';
  const label = channelLabel(channel);
  const interactive = !!channel.isMember && !channel.isArchived;
  const canPost = canPostInChannel(me.role, channel);
  const dmOthers = (channel.memberIds ?? []).filter((id) => id !== me.userId);

  let disabled: string | null = null;
  if (channel.isArchived) disabled = 'This channel is archived. You can read it, but not post.';
  else if (!canPost) disabled = 'Only admins can post in this channel.';

  const intro = (
    <div className="channel-intro">
      {isChannel ? (
        <>
          <h2>
            {channel.kind === 'private' ? '🔒' : '#'} {channel.name}
          </h2>
          <p>
            {channel.description || `This is the very beginning of #${channel.name}.`}
            {channel.createdBy && memberMap.get(channel.createdBy) && <span className="muted"> · Created by {memberMap.get(channel.createdBy)!.displayName}</span>}
          </p>
        </>
      ) : (
        <>
          <div className="dm-intro-avatars">
            {dmOthers.map((id) => (
              <Avatar key={id} name={memberMap.get(id)?.displayName ?? '?'} url={memberMap.get(id)?.avatarUrl} id={id} size={56} />
            ))}
          </div>
          <h2>{label}</h2>
          <p>This is the start of your conversation{dmOthers.length ? ` with ${label}` : ' with yourself — a good place for notes'}.</p>
        </>
      )}
    </div>
  );

  return (
    <div className={`channel-wrap ${threadId ? 'with-thread' : ''}`}>
      <section className="pane channel">
        <header className="channel-head">
          <button className="icon-btn mobile-only" onClick={() => nav(`/w/${wid}`)} aria-label="Back">
            ←
          </button>
          <div className="channel-title" onClick={() => setModal('details')} role="button" tabIndex={0}>
            <h1>
              {isChannel ? (channel.kind === 'private' ? '🔒 ' : '# ') : dmOthers.length === 1 ? <span className={`dot ${online.has(dmOthers[0]) ? 'on' : ''}`} /> : '👥 '}
              {label}
              {channel.isArchived && <span className="tag">archived</span>}
              {channel.postingPolicy === 'admins' && <span className="tag">announcements</span>}
            </h1>
            {channel.topic && <div className="topic">{channel.topic}</div>}
            {channel.kind === 'dm' && dmOthers.length === 1 && memberMap.get(dmOthers[0])?.timezone && (
              <LocalTime className="topic" tz={memberMap.get(dmOthers[0])!.timezone} />
            )}
          </div>
          <div className="channel-actions">
            {isChannel && (
              <button className="btn ghost sm" onClick={() => setModal('details')} title="Members">
                👤 {channel.memberCount ?? ''}
              </button>
            )}
            {workspace.settings.features.pins && (
              <button className="btn ghost sm" onClick={() => setModal('pins')} title="Pinned messages">
                📌
              </button>
            )}
            <button className="btn ghost sm" onClick={() => setModal('details')} title="Details & settings" aria-label="Details & settings">
              ⓘ
            </button>
          </div>
        </header>
        <WelcomeCard />
        {unread && (
          <UnreadBanner
            count={unread.count}
            since={unread.since}
            onJump={async () => {
              if (!covered) await history.loadSince(unread.since);
              window.setTimeout(() => document.getElementById('new-divider')?.scrollIntoView({ block: 'start' }), 60);
            }}
            onMarkRead={catchUp}
          />
        )}
        {history.error && <div className="error-box">{history.error}</div>}
        {history.targetMissing && (
          <div className="inline-notice" role="status">
            That message isn't available. It may have been deleted, or it's somewhere you can't see.
          </div>
        )}
        {toast && (
          <div className="toast" role="status">
            {toast}
          </div>
        )}
        <MessageMenuProvider
          value={{
            scope: 'channel',
            onMarkUnread: (m, lastReadAt) => {
              holdRead.current = true;
              setUnread({ since: lastReadAt, count: messages.filter((x) => x.createdAt > lastReadAt && x.userId !== me.userId).length });
              flash('Marked unread — the channel stays unread until you leave it');
            },
          }}
        >
        <MessageList
          resetKey={`${cid}:${mid ?? ''}`}
          messages={messages}
          hasMore={hasMore}
          loadingOlder={loadingOlder}
          onLoadOlder={loadOlder}
          hasNewer={history.hasNewer}
          loadingNewer={history.loadingNewer}
          onLoadNewer={history.loadNewer}
          focusId={focusId}
          newDividerId={dividerId}
          interactive={interactive}
          editingId={editingId}
          setEditingId={setEditingId}
          onChange={(m) => setMessages((l) => l.map((x) => (x.id === m.id ? m : x)))}
          onRemove={(id) => setMessages((l) => l.filter((x) => x.id !== id))}
          onOpenThread={workspace.settings.features.threads ? openThread : undefined}
          header={intro}
          empty={<div className="empty-inline">No messages yet — say hello 👋</div>}
        />
        </MessageMenuProvider>
        {history.hasNewer && (
          <button className="jump-latest" onClick={() => nav(`/w/${wid}/c/${cid}`)}>
            Jump to latest ↓
          </button>
        )}
        <EphemeralNotes channelId={cid} />
        <TypingLine typingKey={cid} />
        {!channel.isMember && !channel.isArchived && (
          <div className="preview-bar">
            You're previewing <b>#{channel.name}</b>.
            <button
              className="btn primary sm"
              onClick={async () => {
                const r = await api.joinChannel(wid, cid);
                if (r.channel) {
                  setChannel(r.channel);
                  ws.upsertChannel(r.channel);
                }
              }}
            >
              Join channel
            </button>
          </div>
        )}
        <Composer
          channelId={cid}
          placeholder={isChannel ? `Message #${channel.name}` : `Message ${label}`}
          autoFocus
          disabled={disabled}
          onLeft={() => {
            ws.removeChannel(cid);
            nav(`/w/${wid}`);
          }}
          onEditLast={() => {
            const mine = [...messages].reverse().find((m) => m.userId === me.userId);
            if (mine) setEditingId(mine.id);
          }}
          onSend={async (body, attachmentIds) => {
            const r = await api.postMessage(wid, cid, { body, attachmentIds });
            if (history.hasNewer) nav(`/w/${wid}/c/${cid}`);
            else setMessages((l) => (l.some((x) => x.id === r.message.id) ? l : [...l, r.message]));
            if (!channel.isMember) {
              const c = await api.getChannel(wid, cid);
              setChannel(c.channel);
              ws.upsertChannel(c.channel);
            }
          }}
        />
      </section>
      {threadId && <ThreadPanel channel={channel} rootId={threadId} focusId={threadFocus} onClose={closeThread} />}
      {modal === 'details' && (
        <ChannelDetails
          channel={channel}
          onClose={() => setModal(null)}
          onChanged={(c) => {
            setChannel(c);
            if (c.isMember && !c.isArchived) ws.upsertChannel(c);
            else ws.removeChannel(c.id);
          }}
          onLeft={() => {
            ws.removeChannel(cid);
            nav(`/w/${wid}`);
          }}
        />
      )}
      {modal === 'pins' && <PinsModal channel={channel} onClose={() => setModal(null)} onOpen={(m) => (setModal(null), openThread(m))} />}
    </div>
  );
}

function PinsModal({ channel, onClose, onOpen }: { channel: Channel; onClose: () => void; onOpen: (m: Message) => void }) {
  const { wid } = useWorkspace();
  const [pins, setPins] = useState<Message[] | null>(null);
  useEffect(() => {
    api.listPins(wid, channel.id).then((r) => setPins(r.messages));
  }, [wid, channel.id]);
  return (
    <Modal title="Pinned messages" onClose={onClose} wide>
      {!pins ? (
        <p className="muted">Loading…</p>
      ) : pins.length === 0 ? (
        <Empty icon="📌" title="Nothing pinned yet">
          Hover over any message and click 📌 to keep important things one click away.
        </Empty>
      ) : (
        <div className="result-list">
          {pins.map((m) => (
            <MessageItem
              key={m.id}
              message={m}
              interactive={!!channel.isMember}
              onChange={(x) => setPins((l) => (x.pinned ? l!.map((p) => (p.id === x.id ? x : p)) : l!.filter((p) => p.id !== x.id)))}
              onRemove={(id) => setPins((l) => l!.filter((p) => p.id !== id))}
              onOpenThread={onOpen}
            />
          ))}
        </div>
      )}
    </Modal>
  );
}

function ChannelDetails({
  channel,
  onClose,
  onChanged,
  onLeft,
}: {
  channel: Channel;
  onClose: () => void;
  onChanged: (c: Channel) => void;
  onLeft: () => void;
}) {
  const { wid, me, members, memberMap, online } = useWorkspace();
  const { openProfile } = usePeople();
  const [tab, setTab] = useState<'about' | 'members' | 'settings'>('about');
  const [userIds, setUserIds] = useState<string[]>([]);
  const [topic, setTopic] = useState(channel.topic);
  const [description, setDescription] = useState(channel.description);
  const [name, setName] = useState(channel.name);
  const [adding, setAdding] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const isChannel = channel.kind === 'public' || channel.kind === 'private';
  const canManage = canManageChannel(me.role, me.userId, channel);
  const admin = isAdmin(me.role);

  useEffect(() => {
    api.channelMembers(wid, channel.id).then((r) => setUserIds(r.userIds));
  }, [wid, channel.id]);

  async function run(fn: () => Promise<void>) {
    setErr(null);
    setSaved(false);
    try {
      await fn();
      setSaved(true);
    } catch (e) {
      setErr(errMsg(e));
    }
  }

  const candidates = members.filter(
    (m) => !m.deactivated && !userIds.includes(m.userId) && (m.displayName.toLowerCase().includes(adding.toLowerCase()) || m.email.includes(adding.toLowerCase())),
  );

  return (
    <Modal title={isChannel ? `#${channel.name}` : 'Conversation details'} onClose={onClose} wide>
      <div className="tabs">
        <button className={tab === 'about' ? 'on' : ''} onClick={() => setTab('about')}>
          About
        </button>
        <button className={tab === 'members' ? 'on' : ''} onClick={() => setTab('members')}>
          Members ({userIds.length})
        </button>
        {channel.isMember && (
          <button className={tab === 'settings' ? 'on' : ''} onClick={() => setTab('settings')}>
            Notifications
          </button>
        )}
      </div>
      {err && <div className="error-box">{err}</div>}
      {saved && <div className="ok-box">Saved</div>}

      {tab === 'about' && (
        <div className="form">
          {isChannel && canManage && (
            <label>
              Name
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
          )}
          {isChannel && (
            <label>
              Topic <span className="hint">Shown in the header. Anyone in the channel can change it.</span>
              <input value={topic} onChange={(e) => setTopic(e.target.value)} disabled={!channel.isMember || me.role === 'guest'} placeholder="What's this channel about right now?" />
            </label>
          )}
          {isChannel && (
            <label>
              Description
              <textarea value={description} onChange={(e) => setDescription(e.target.value)} disabled={!canManage} rows={3} />
            </label>
          )}
          {isChannel && (channel.isMember || canManage) && (
            <button
              className="btn primary"
              onClick={() =>
                run(async () => {
                  const patch: Record<string, string> = {};
                  if (topic !== channel.topic) patch.topic = topic;
                  if (canManage && description !== channel.description) patch.description = description;
                  if (canManage && name !== channel.name) patch.name = name;
                  if (!Object.keys(patch).length) return;
                  const r = await api.updateChannel(wid, channel.id, patch);
                  onChanged(r.channel);
                })
              }
            >
              Save
            </button>
          )}
          {isChannel && admin && (
            <div className="setting-row">
              <div>
                <b>Announcement channel</b>
                <div className="hint">Only admins can post. Everyone can still react and reply in threads.</div>
              </div>
              <Toggle
                on={channel.postingPolicy === 'admins'}
                onChange={(v) => run(async () => onChanged((await api.updateChannel(wid, channel.id, { postingPolicy: v ? 'admins' : 'everyone' })).channel))}
              />
            </div>
          )}
          {channel.kind === 'public' && admin && (
            <div className="setting-row">
              <div>
                <b>Default channel</b>
                <div className="hint">New members join this channel automatically.</div>
              </div>
              <Toggle on={channel.isDefault} onChange={(v) => run(async () => onChanged((await api.updateChannel(wid, channel.id, { isDefault: v })).channel))} />
            </div>
          )}
          <div className="danger-zone">
            {channel.isMember && channel.kind !== 'dm' && !channel.isDefault && (
              <button
                className="btn"
                onClick={() =>
                  run(async () => {
                    if (channel.kind === 'private' && !confirm('Leave this private channel? You will need an invite to rejoin.')) return;
                    await api.leaveChannel(wid, channel.id);
                    onLeft();
                  })
                }
              >
                Leave {isChannel ? 'channel' : 'conversation'}
              </button>
            )}
            {isChannel && canManage && (
              <button
                className="btn danger"
                onClick={() =>
                  run(async () => {
                    if (!channel.isArchived && !confirm(`Archive #${channel.name}? It becomes read-only and leaves everyone's sidebar.`)) return;
                    const r = await api.archiveChannel(wid, channel.id, !channel.isArchived);
                    onChanged({ ...channel, ...r.channel });
                  })
                }
              >
                {channel.isArchived ? 'Unarchive channel' : 'Archive channel'}
              </button>
            )}
          </div>
        </div>
      )}

      {tab === 'members' && (
        <div>
          {isChannel && channel.isMember && me.role !== 'guest' && !channel.isArchived && (
            <div className="add-member">
              <input placeholder="Add people by name or email" value={adding} onChange={(e) => setAdding(e.target.value)} />
              {adding && (
                <ul className="pick-list">
                  {candidates.slice(0, 6).map((m) => (
                    <li key={m.userId}>
                      <button
                        onClick={() =>
                          run(async () => {
                            const r = await api.addChannelMembers(wid, channel.id, [m.userId]);
                            setUserIds(r.userIds);
                            setAdding('');
                          })
                        }
                      >
                        <Avatar name={m.displayName} url={m.avatarUrl} id={m.userId} size={24} /> {m.displayName} <span className="muted">{m.email}</span>
                      </button>
                    </li>
                  ))}
                  {candidates.length === 0 && <li className="muted">No one else to add</li>}
                </ul>
              )}
            </div>
          )}
          <ul className="member-list">
            {userIds.map((id) => {
              const m = memberMap.get(id);
              return (
                <li key={id}>
                  <Avatar name={m?.displayName ?? '?'} url={m?.avatarUrl} id={id} size={32} online={online.has(id)} />
                  <div className="grow">
                    <div>
                      <button type="button" className="link" onClick={() => openProfile(id)}>
                        {m?.displayName ?? 'Former member'}
                      </button>{' '}
                      {id === me.userId && <span className="muted">(you)</span>}
                    </div>
                    <div className="muted small">{m?.title || m?.email}</div>
                  </div>
                  {m && m.role !== 'member' && <span className="tag">{m.role}</span>}
                  {isChannel && canManage && id !== me.userId && !channel.isDefault && (
                    <button
                      className="btn ghost sm"
                      onClick={() =>
                        run(async () => {
                          await api.removeChannelMember(wid, channel.id, id);
                          setUserIds((l) => l.filter((x) => x !== id));
                        })
                      }
                    >
                      Remove
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {tab === 'settings' && channel.isMember && (
        <div className="form">
          <fieldset className="radio-group">
            <legend>Notify me about</legend>
            {(
              [
                ['default', 'My default', 'Follows your notification preferences'],
                ['all', 'Every new message', 'Best for small or important channels'],
                ['mentions', 'Only @mentions', 'You still see unread counts'],
                ['none', 'Nothing', 'Check in when you want'],
              ] as [NotifyLevel | 'default', string, string][]
            ).map(([v, l, h]) => (
              <label key={v} className="radio">
                <input
                  type="radio"
                  name="notify"
                  checked={(channel.notify ?? 'default') === v}
                  onChange={() => run(async () => onChanged((await api.setChannelPrefs(wid, channel.id, { notify: v })).channel!))}
                />
                <span>
                  <b>{l}</b> <span className="hint">{h}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <div className="setting-row">
            <div>
              <b>Mute</b>
              <div className="hint">Muted conversations are dimmed in the sidebar and never notify.</div>
            </div>
            <Toggle on={!!channel.muted} onChange={(v) => run(async () => onChanged((await api.setChannelPrefs(wid, channel.id, { muted: v })).channel!))} />
          </div>
        </div>
      )}
    </Modal>
  );
}
