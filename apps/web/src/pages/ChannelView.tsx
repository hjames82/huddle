import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { SummarizeButton } from '../components/AiSummary';
import { WorkflowShortcutsButton } from '../components/workflows/WorkflowShortcuts';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { canPostInChannel, channelColor, firstUnreadId, inChannelTimeline, permalinkPath, type Channel, type Message } from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { useWorkspace } from '../state/workspace';
import { useSocketEvent } from '../state/socket';
import { MessageList } from '../components/MessageList';
import { Composer } from '../components/Composer';
import { ThreadPanel } from '../components/ThreadPanel';
import { TypingLine } from '../components/TypingLine';
import { Avatar } from '../components/Avatar';
import { Empty } from '../components/Empty';
import { WelcomeCard } from '../components/WelcomeCard';
import { copyText, MessageMenuProvider } from '../components/MessageMenu';
import type { DetailsTab } from '../components/ChannelDetails';
import { lazyPage } from '../lib/lazyPage';
import { ChannelGlyph } from '../components/shell/ChannelGlyph';
import { Icon } from '../components/ui/Icon';
import { Menu, type MenuEntry } from '../components/ui/Menu';
import { Tabs } from '../components/ui/Tabs';
import { useToast } from '../components/ui/Toast';
import { UnreadBanner } from '../components/UnreadBanner';
import { useChannelMessages } from '../state/useChannelMessages';
import { sendQueued, useOutbox } from '../state/outbox';
import { settlePending } from '@huddle/shared';
import { useMarkAllRead } from '../lib/useMarkAllRead';
import { EphemeralNotes } from '../components/CommandBits';
import { LocalTime } from '../components/LocalTime';
import { HuddleHeaderControl } from '../components/huddles/HuddleBits';
import { BookmarksBar } from '../components/collab/BookmarksBar';
import { ChannelCanvasTab } from '../components/collab/CanvasPane';
import { useConversationPath, useSplitListPath, useSplitPage } from '../components/shell/SplitView';
import { useShell } from '../state/shell';
import { ClientChannelTag } from '../components/clients/ClientTags';

// polish: channel details, files and pins load when first opened.
const ChannelDetails = lazyPage<ComponentProps<typeof import('../components/ChannelDetails').ChannelDetails>>(() => import('../components/ChannelDetails'), 'ChannelDetails');
const ChannelFiles = lazyPage<{ channelId: string }>(() => import('../components/ChannelDetails'), 'ChannelFiles');
const ChannelPins = lazyPage<ComponentProps<typeof import('../components/ChannelDetails').ChannelPins>>(() => import('../components/ChannelDetails'), 'ChannelPins');

export function ChannelView() {
  const { cid = '', mid } = useParams();
  const [params, setSearchParams] = useSearchParams();
  // v2: change only our own keys (thread / focus / tab) so a list page's query (search terms) survives.
  const split = useSplitPage();
  // Beside search results, `tab` is the search's own; the conversation's view uses `ctab`.
  const TAB = split === 'search' ? 'ctab' : 'tab';
  const setParams = useCallback(
    (next: Record<string, string>, opts?: { replace?: boolean }) =>
      setSearchParams((cur) => {
        const p = new URLSearchParams(cur);
        for (const k of ['thread', 'focus', TAB]) p.delete(k);
        for (const [k, v] of Object.entries(next)) p.set(k === 'tab' ? TAB : k, v);
        return p;
      }, opts),
    [setSearchParams, TAB],
  );
  const convoPath = useConversationPath();
  const tab = (['files', 'pins', 'canvas'].includes(params.get(TAB) ?? '') ? params.get(TAB) : 'messages') as 'messages' | 'files' | 'pins' | 'canvas';
  const listPath = useSplitListPath();
  const { setDrawerOpen } = useShell();
  const threadId = params.get('thread');
  const threadFocus = params.get('focus');
  const nav = useNavigate();
  const ws = useWorkspace();
  const { wid, me, workspace, setActiveChannelId, markRead, channelLabel, memberMap, online, channels } = ws;
  const [channel, setChannel] = useState<Channel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [modal, setModal] = useState<'details' | null>(null);
  const [detailsTab, setDetailsTab] = useState<DetailsTab>('about');

  const [pinCount, setPinCount] = useState(0);
  const [channelMemberPreview, setMemberPreview] = useState<string[]>([]);
  const toast = useToast();
  const readTimer = useRef<number | undefined>(undefined);
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const history = useChannelMessages(wid, cid, mid ?? null);
  const { messages, setMessages, hasMore, loadingOlder, loadOlder } = history;
  // polish: optimistic sends ("Sending…", "Not sent · Retry") sit after the loaded messages.
  const outgoing = useOutbox(wid, cid, null, messages);
  const timeline = useMemo(() => (outgoing.length ? [...messages, ...outgoing] : messages), [messages, outgoing]);
  /** Message to scroll to: the permalink target, or its thread's root for replies. */
  const [focusId, setFocusId] = useState<string | null>(null);
  /** Snapshot of where you'd read up to when you opened the channel ("New" line + banner). */
  const [unread, setUnread] = useState<{ since: string; count: number } | null>(null);
  /** After "Mark unread", stop auto-marking this channel read until you leave it. */
  const holdRead = useRef(false);
  const markAllRead = useMarkAllRead();
  const readNow = useCallback(() => {
    if (!holdRead.current) markRead(cid);
  }, [cid, markRead]);
  const flash = useCallback((text: string) => toast(text), [toast]);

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
    setMemberPreview([]);
    setPinCount(0);
    holdRead.current = false;
    setActiveChannelId(cid);
    api
      .getChannel(wid, cid)
      .then((c) => {
        if (!live) return;
        setChannel(c.channel);
        if (c.channel.kind === 'public' || c.channel.kind === 'private')
          api
            .channelMembers(wid, cid)
            .then((r) => live && setMemberPreview(r.userIds))
            .catch(() => {});
        if (workspaceRef.current.settings.features.pins)
          api
            .listPins(wid, cid)
            .then((r) => live && setPinCount(r.messages.length))
            .catch(() => {});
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
        if (message.channelId !== cid) nav(split ? convoPath(`c/${message.channelId}/m/${message.id}`) : permalinkPath(wid, message.channelId, message.id), { replace: true });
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

  const openThread = (m: Message) => setParams(tab === 'messages' ? { thread: m.id } : { tab, thread: m.id });
  const closeThread = () => setParams(tab === 'messages' ? {} : { tab });
  // Only place the "New" line once the history reaches back far enough to know where it goes.
  const covered = !!unread && (!hasMore || (!!messages[0] && messages[0].createdAt <= unread.since));
  const dividerId = unread && covered ? firstUnreadId(messages, unread.since, me.userId) : null;

  if (error && !channel)
    return (
      <div className="pane">
        <Empty icon="lock" title="Can't open this conversation" action={<button className="btn" onClick={() => nav(`/w/${wid}`)}>Go home</button>}>
          {error}
        </Empty>
      </div>
    );
  if (!channel)
    return (
      <div className="pane loading" aria-busy>
        <div className="skeleton-head" />
      </div>
    );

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
          <div className="intro-icon" style={{ background: channelColor(channel), color: '#fff' }} aria-hidden>
            {channel.iconEmoji ? channel.iconEmoji : <Icon name={channel.kind === 'private' ? 'lock' : 'hash'} size={28} strokeWidth={2.2} />}
          </div>
          <h2>{channel.name}</h2>
          <p>
            {channel.description || `This is the very beginning of the #${channel.name} channel.`}
            {channel.createdBy && memberMap.get(channel.createdBy) && <span className="muted"> Created by {memberMap.get(channel.createdBy)!.displayName}.</span>}
          </p>
          {channel.isMember && (
            <div className="intro-actions">
              {me.role !== 'guest' && (
                <button type="button" className="btn sm" onClick={() => (setDetailsTab('members'), setModal('details'))}>
                  <Icon name="userPlus" size={14} /> Add people
                </button>
              )}
              {me.role !== 'guest' && (
                <button type="button" className="btn sm" onClick={() => (setDetailsTab('about'), setModal('details'))}>
                  <Icon name="edit" size={14} /> Edit description
                </button>
              )}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="dm-intro-avatars">
            {(dmOthers.length ? dmOthers : [me.userId]).map((id) => (
              <Avatar key={id} name={memberMap.get(id)?.displayName ?? '?'} url={memberMap.get(id)?.avatarUrl} id={id} size={72} />
            ))}
          </div>
          <h2>{label}</h2>
          <p>This is the start of your conversation{dmOthers.length ? ` with ${label}` : ' with yourself — a good place for notes'}.</p>
        </>
      )}
    </div>
  );

  const members = channel.memberIds ?? [];
  const stack = (isChannel ? channelMemberPreview : dmOthers).slice(0, 3);
  const pinsOn = workspace.settings.features.pins;
  const dmPerson = channel.kind === 'dm' && dmOthers.length === 1 ? memberMap.get(dmOthers[0]) : undefined;
  const headerMenu: MenuEntry[] = [
    { label: isChannel ? 'Channel details' : 'Conversation details', icon: 'info', onSelect: () => setModal('details') },
    ...(channel.isMember ? [{ label: 'Notifications…', icon: 'bell' as const, onSelect: () => (setDetailsTab('notifications'), setModal('details')) }] : []),
    ...(channel.isMember
      ? [
          {
            label: channel.muted ? `Unmute ${isChannel ? 'channel' : 'conversation'}` : `Mute ${isChannel ? 'channel' : 'conversation'}`,
            icon: channel.muted ? ('bell' as const) : ('bellOff' as const),
            onSelect: () =>
              api
                .setChannelPrefs(wid, cid, { muted: !channel.muted })
                .then((r) => {
                  if (r.channel) {
                    setChannel(r.channel);
                    ws.upsertChannel(r.channel);
                  }
                  toast(channel.muted ? 'Unmuted' : 'Muted — no notifications from here');
                })
                .catch((e) => toast(errMsg(e), 'error')),
          },
        ]
      : []),
    { label: 'Copy link', icon: 'link', onSelect: () => copyText(`${window.location.origin}/w/${wid}/c/${cid}`).then((ok) => toast(ok ? 'Link copied' : 'Could not copy', ok ? 'success' : 'error')) },
    { label: `Search in ${isChannel ? `#${channel.name}` : 'conversation'}`, icon: 'search', onSelect: () => nav(`/w/${wid}/search?q=${encodeURIComponent(isChannel ? `in:#${channel.name} ` : '')}`) },
  ];
  void members;

  return (
    <div className={`channel-wrap ${threadId ? 'with-thread' : ''} ${split ? 'in-split' : ''}`}>
      <section className="pane channel" aria-label={isChannel ? `Channel ${channel.name}` : `Conversation with ${label}`}>
        <header className="channel-head">
          <div className="channel-head-row">
            <button
              type="button"
              className="icon-btn phone-back"
              aria-label={listPath ? 'Back to list' : 'Open navigation'}
              onClick={() => (listPath ? nav(listPath) : setDrawerOpen(true))}
            >
              <Icon name={listPath ? 'chevronLeft' : 'menu'} size={20} />
            </button>
            <button type="button" className="channel-title" onClick={() => (setDetailsTab('about'), setModal('details'))} aria-label={`${label} details`}>
              <span className="channel-tile">
                <ChannelGlyph channel={channel} size={34} presence tile />
              </span>
              <span className="channel-title-text">
                <span className="channel-name-row">
                  <span className="channel-name">{label}</span>
                  <ClientChannelTag channel={channel} />
                  {channel.isArchived && <span className="tag">Archived</span>}
                  {channel.postingPolicy === 'admins' && <span className="tag">Announcements</span>}
                  {channel.muted && (
                    <span className="tag" title="Muted">
                      <Icon name="bellOff" size={11} /> Muted
                    </span>
                  )}
                </span>
                <span className="channel-sub">
                  {channel.topic && <span className="channel-topic">{channel.topic}</span>}
                  {dmPerson?.timezone && <LocalTime className="channel-topic" tz={dmPerson.timezone} />}
                  {(isChannel || dmOthers.length > 1) && (
                    <span className="channel-count">
                      {(channel.memberCount ?? dmOthers.length + 1).toLocaleString()} {(channel.memberCount ?? dmOthers.length + 1) === 1 ? 'person' : 'people'}
                    </span>
                  )}
                  {!channel.topic && !dmPerson?.timezone && !isChannel && dmOthers.length <= 1 && <span className="channel-topic">{dmPerson?.title || 'Direct message'}</span>}
                </span>
              </span>
            </button>
            <div className="grow" />
            <div className="channel-actions">
              {(isChannel || dmOthers.length > 1) && (
                <button type="button" className="member-stack-btn" aria-label={`${channel.memberCount ?? members.length} members`} data-tooltip="View members" onClick={() => (setDetailsTab('members'), setModal('details'))}>
                  <span className="avatar-stack">
                    {stack.map((id) => (
                      <Avatar key={id} name={memberMap.get(id)?.displayName ?? '?'} url={memberMap.get(id)?.avatarUrl} id={id} size={22} />
                    ))}
                  </span>
                </button>
              )}
              <HuddleHeaderControl channel={channel} />
              <button
                type="button"
                className={`pill-btn ${tab === 'canvas' ? 'on' : ''}`}
                aria-pressed={tab === 'canvas'}
                onClick={() => setParams(tab === 'canvas' ? {} : { tab: 'canvas' })}
              >
                <Icon name="edit" size={15} />
                <span className="pill-btn-label">Canvas</span>
              </button>
              {isChannel && <WorkflowShortcutsButton channelId={cid} />}
              <SummarizeButton scope={{ scope: 'channel', channelId: cid }} title={`Summary of ${isChannel ? `#${channel.name}` : label}`} subtitle="Unread messages, or the last 24 hours" />
              <button type="button" className="pill-btn round" aria-label={isChannel ? 'Space details' : 'Conversation details'} data-tooltip="Details" onClick={() => (setDetailsTab('about'), setModal('details'))}>
                <Icon name="info" size={16} />
              </button>
              <Menu label={isChannel ? 'More space actions' : 'More actions'} className="pill-btn round" items={headerMenu} align="end" width={260}>
                <Icon name="moreH" size={16} />
              </Menu>
            </div>
          </div>
          <Tabs
            label="Conversation views"
            className="channel-tabs"
            size="sm"
            value={tab === 'canvas' ? 'messages' : tab}
            onChange={(t) => setParams(t === 'messages' ? {} : { tab: t })}
            items={[
              { id: 'messages', label: 'Messages', icon: 'message' },
              { id: 'files', label: 'Files', icon: 'file' },
              { id: 'pins', label: pinCount ? `Pins · ${pinCount}` : 'Pins', icon: 'pin', hidden: !pinsOn },
            ]}
          />
          <BookmarksBar channelId={cid} />
        </header>
        {tab === 'canvas' && <ChannelCanvasTab channelId={cid} />}
        {tab === 'files' && <ChannelFiles channelId={cid} />}
        {tab === 'pins' && pinsOn && <ChannelPins channel={channel} onOpen={(m) => setParams({ thread: m.id })} onCount={setPinCount} />}
        {tab === 'messages' && (
          <>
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
        {history.error && <div className="error-box inset">{history.error}</div>}
        {history.targetMissing && (
          <div className="inline-notice inset" role="status">
            <Icon name="info" /> That message isn't available. It may have been deleted, or it's somewhere you can't see.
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
          messages={timeline}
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
          empty={<div className="empty-inline">No messages yet. Say hello!</div>}
          footer={<EphemeralNotes channelId={cid} />}
        />
        </MessageMenuProvider>
        {history.hasNewer && (
          <button type="button" className="jump-latest" onClick={() => nav(convoPath(`c/${cid}`))}>
            Jump to latest <Icon name="arrowDown" size={14} />
          </button>
        )}
        <TypingLine typingKey={cid} />
        {!channel.isMember && !channel.isArchived && (
          <div className="preview-bar">
            <span>
              You're viewing <b>#{channel.name}</b>
            </span>
            <button
              type="button"
              className="btn primary"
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
          autoFocus={!split}
          disabled={disabled}
          onLeft={() => {
            ws.removeChannel(cid);
            nav(`/w/${wid}`);
          }}
          onEditLast={() => {
            const mine = [...messages].reverse().find((m) => m.userId === me.userId);
            if (mine) setEditingId(mine.id);
          }}
          onSend={async (body, attachmentIds, meta) => {
            if (history.hasNewer) nav(convoPath(`c/${cid}`));
            const joining = !channel.isMember;
            sendQueued(wid, me.userId, { channelId: cid, body, attachmentIds, meta }, async (m) => {
              setMessages((l) => (m.channelId === cid ? settlePending(l, m) : l));
              if (joining) {
                const c = await api.getChannel(wid, cid);
                setChannel(c.channel);
                ws.upsertChannel(c.channel);
              }
            });
          }}
        />
          </>
        )}
      </section>
      {threadId && <ThreadPanel channel={channel} rootId={threadId} focusId={threadFocus} onClose={closeThread} />}
      {modal === 'details' && (
        <ChannelDetails
          channel={channel}
          initialTab={detailsTab}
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
    </div>
  );
}
