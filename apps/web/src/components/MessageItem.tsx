import { useRef, useState } from 'react';
import { canDeleteMessage, canEditMessage, canViewEditHistory, DELETED_USER_NAME, mediaKind, type Message } from '@huddle/shared';
import { DeletedMessage } from './DeletedMessage';
import { api, errMsg, tokenStore } from '../lib/api';
import { decodeMentions } from '../lib/mentions';
import { agoLabel, formatSize, fullLabel, timeLabel } from '../lib/time';
import { fileBadge } from '../lib/files';
import { useWorkspace } from '../state/workspace';
import { usePeople } from '../state/people';
import { useEmoji } from '../state/emoji';
import { Avatar } from './Avatar';
import { Body } from './Body';
import { Composer } from './Composer';
import { MessageRefs, ReplyContext } from './MessageRefs';
import { useMessageLinkActions } from './MessageMenu';
import { ReminderActions, useRemindItems } from './CommandBits';
import { EmojiGlyph, emojiLabel } from './Emoji';
import { EmojiPicker } from './EmojiPicker';
import { LinkPreviews } from './LinkPreviews';
import { IMAGE_RE, imagesOf, Lightbox, useLightbox } from './Lightbox';
import { ShareModal } from './ShareModal';
import { ConfirmDialog } from './Modal';
import { GifView } from './Gif';
import { HuddleCard } from './huddles/HuddleBits';
import { MediaAttachment } from './Clips';
import { ProfileHover } from './ProfileHover';
import { Icon } from './ui/Icon';
import { MenuPopup, type MenuEntry } from './ui/Menu';
import { useToast } from './ui/Toast';
import { IntentCardHead, IntentLabel, IntentPanel, ReceiptsLine } from './actions/MessageActions';
import { AppIcon, MessageBlocks } from './apps/Blocks';
import { CollabEmbeds } from './collab/CollabEmbeds';
import { EditedLabel } from './chan/ChanBits';
import { useRetagItems } from './chan/Retag';
import { PendingStatus } from './polish/PendingStatus';
import { useFileKey } from '../lib/useFileKey';
import { ClientTag } from './clients/ClientBits';

const DEFAULT_QUICK = ['✅', '👀', '🙌'];

interface Props {
  message: Message;
  /** A continuation of the previous message by the same person (no avatar/name). */
  compact?: boolean;
  /** Can the viewer interact (member of channel, not archived)? */
  interactive: boolean;
  inThread?: boolean;
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  onChange: (m: Message) => void;
  onRemove: (id: string) => void;
  onOpenThread?: (m: Message) => void;
  /** Shown above the message, e.g. in search results. */
  context?: string;
}

export function MessageItem({ message: m, compact, interactive, inThread, editing, onEditingChange, onChange, onRemove, onOpenThread, context }: Props) {
  if (m.pending) interactive = false; // polish: optimistic copy until the server has it
  const { wid, workspace, me, memberMap } = useWorkspace();
  const { groupMap, openProfile } = usePeople();
  const { recent } = useEmoji();
  useFileKey(); // scale: re-sign attachment URLs when the file key rotates
  const toast = useToast();
  const links = useMessageLinkActions();
  const remind = useRemindItems(m);
  const retag = useRetagItems(m, onChange); // chan: change the tag after posting (author only)
  /** Which button opened the reaction picker (toolbar or the + next to reactions). */
  const [picker, setPickerFrom] = useState<'bar' | 'row' | null>(null);
  const [more, setMore] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const pickerBtn = useRef<HTMLButtonElement>(null);
  const rowPickerBtn = useRef<HTMLButtonElement>(null);
  const moreBtn = useRef<HTMLButtonElement>(null);
  const lightbox = useLightbox();
  const [soloImage, setSoloImage] = useState<number | null>(null);
  const [localEditing, setLocalEditing] = useState(false);
  const isEditing = editing ?? localEditing;
  const setEditing = onEditingChange ?? setLocalEditing;
  const author = memberMap.get(m.userId);
  const s = workspace.settings;
  const f = s.features;
  const canEdit = interactive && canEditMessage(me.userId, m, s);
  const canDelete = interactive && canDeleteMessage(me.role, me.userId, m, s);
  const canPin = interactive && f.pins && me.role !== 'guest';
  const canReact = interactive && f.reactions;
  const canThread = f.threads && !inThread && !m.parentId && !!onOpenThread;
  const token = tokenStore.get();
  const mentionsMe = m.userId !== me.userId && m.mentions.includes(me.userId);
  const quick = [...recent.filter((e) => !e.startsWith(':')), ...DEFAULT_QUICK].filter((e, i, l) => l.indexOf(e) === i).slice(0, 3);
  const images = m.attachments.filter((a) => IMAGE_RE.test(a.mimeType));
  const media = m.attachments.filter((a) => !IMAGE_RE.test(a.mimeType) && mediaKind(a)); // huddles: clips play inline
  const files = m.attachments.filter((a) => !IMAGE_RE.test(a.mimeType) && !mediaKind(a));

  async function react(emoji: string) {
    setPickerFrom(null);
    try {
      const r = await api.toggleReaction(wid, m.id, emoji);
      onChange({ ...m, reactions: r.reactions });
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  }
  async function del() {
    try {
      await api.deleteMessage(wid, m.id);
      // harden: a thread root with replies stays as a placeholder.
      if (!m.parentId && m.replyCount > 0) onChange({ ...m, deleted: true, body: '', reactions: [], attachments: [], gif: null, pinned: false });
      else onRemove(m.id);
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  }
  async function pin() {
    try {
      await api.setPinned(wid, m.id, !m.pinned);
      onChange({ ...m, pinned: !m.pinned });
      toast(m.pinned ? 'Unpinned from the conversation' : 'Pinned to the conversation');
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  }
  async function save() {
    try {
      await api.setSaved(wid, m.id, !m.saved);
      onChange({ ...m, saved: !m.saved });
      toast(m.saved ? 'Removed from Later' : 'Saved for later');
    } catch (e) {
      toast(errMsg(e), 'error');
    }
  }

  const moreItems: MenuEntry[] = [
    ...(canReact
      ? ([
          {
            custom: (
              <div className="menu-quick-react" role="group" aria-label="Quick reactions">
                {quick.map((e) => (
                  <button key={e} type="button" className="quick-react" aria-label={`React with ${emojiLabel(e)}`} onClick={() => (setMore(false), void react(e))}>
                    <EmojiGlyph value={e} />
                  </button>
                ))}
              </div>
            ),
          },
          'sep',
        ] as MenuEntry[])
      : []),
    { label: m.saved ? 'Remove from Later' : 'Save for later', icon: m.saved ? 'bookmarkFill' : 'bookmark', onSelect: () => void save() },
    { label: 'Share message…', icon: 'share', onSelect: () => setSharing(true) },
    ...(canThread ? [{ label: 'Reply in thread', icon: 'message' as const, onSelect: () => onOpenThread!(m) }] : []),
    { label: 'Copy link', icon: 'link', onSelect: () => void links.copyLink(m) },
    ...(interactive ? [{ label: 'Mark unread', icon: 'unread' as const, onSelect: () => void links.markUnread(m) }] : []),
    ...(remind.items ? [{ label: 'Remind me about this', icon: 'alarm' as const, submenu: remind.items }] : []),
    ...(canPin ? [{ label: m.pinned ? 'Unpin from conversation' : 'Pin to conversation', icon: 'pin' as const, onSelect: pin }] : []),
    ...(canEdit || canDelete || (interactive && retag) ? (['sep'] as MenuEntry[]) : []),
    ...(canEdit ? [{ label: 'Edit message', icon: 'edit' as const, onSelect: () => setEditing(true) }] : []),
    ...(interactive && retag ? [{ label: m.intent ? 'Change tag' : 'Add a tag', icon: 'flag' as const, submenu: retag }] : []),
    ...(canDelete ? [{ label: 'Delete message…', icon: 'trash' as const, danger: true, onSelect: () => setConfirmDelete(true) }] : []),
  ];

  const content = (
    <>
          {isEditing ? (
        <Composer
          channelId={m.channelId}
          placeholder="Edit message"
          autoFocus
          allowFiles={false}
          submitLabel="Save"
          initial={decodeMentions(m.body, memberMap, groupMap)}
          onCancel={() => setEditing(false)}
          onSend={async (body) => {
            const r = await api.editMessage(wid, m.id, body);
            onChange(r.message);
            setEditing(false);
          }}
        />
      ) : m.huddleId ? (
        <HuddleCard message={m} />
      ) : m.blocks?.length ? (
        <MessageBlocks blocks={m.blocks} messageId={m.id} interactive={interactive} />
      ) : (
        m.body && !m.poll && (
          <div className="msg-body">
            <Body
              body={m.body}
              trailing={m.editedAt && <EditedLabel m={m} canView={canViewEditHistory(me.role, me.userId, m, s)} />}
            />
          </div>
        )
      )}
      {m.gif && <GifView gif={m.gif} />}
      {!isEditing && <MessageRefs m={m} />}
      {!isEditing && <LinkPreviews message={m} onChange={onChange} />}
      {!isEditing && <CollabEmbeds m={m} />}
      {images.length > 0 && (
        <div className={`att-images n${Math.min(images.length, 4)}`}>
          {images.map((a) => (
            <a
              key={a.id}
              href={api.fileUrl(a, token)}
              target="_blank"
              rel="noreferrer"
              className="att-image"
              aria-label={`View ${a.filename}`}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey) return; // let people open a new tab
                e.preventDefault();
                if (lightbox) lightbox.open(a.id);
                else setSoloImage(imagesOf([m]).findIndex((x) => x.attachment.id === a.id));
              }}
            >
              <img src={api.fileUrl(a, token)} alt={a.filename} loading="lazy" />
            </a>
          ))}
        </div>
      )}
      {media.map((a) => (
        <MediaAttachment key={a.id} a={a} />
      ))}
      {files.length > 0 && (
        <div className="att-files">
          {files.map((a) => {
            const b = fileBadge(a.filename, a.mimeType);
            return (
              <a key={a.id} href={api.fileUrl(a, token)} target="_blank" rel="noreferrer" className="att-file">
                <span className="file-tile" style={{ background: b.color }} aria-hidden>
                  {b.label}
                </span>
                <span className="att-file-text">
                  <span className="att-name">{a.filename}</span>
                  <span className="att-meta">
                    {b.label} · {formatSize(a.size)}
                  </span>
                </span>
                <span className="att-dl" aria-hidden>
                  <Icon name="download" size={16} />
                </span>
              </a>
            );
          })}
        </div>
      )}
    </>
  );

  const replyIds = (m.replyUserIds?.length ? m.replyUserIds : [m.userId]).slice(0, 5);
  const busy = !!picker || more;
  // harden (P0-9): placeholders for deleted messages and deleted accounts.
  if (m.deleted) return <DeletedMessage message={m} onOpenThread={canThread ? onOpenThread : undefined} inThread={inThread} />;
  const authorName = m.authorDeleted ? DELETED_USER_NAME : m.app?.username || author?.displayName || m.app?.name || 'Former member';
  const showProfile = () => !m.authorDeleted && openProfile(m.userId);

  return (
    <div
      className={`msg ${busy ? 'picking' : ''} ${compact ? 'compact' : ''} ${m.pinned ? 'pinned' : ''} ${isEditing ? 'editing' : ''} ${mentionsMe ? 'mentions-me' : ''} ${m.pending ? `pending ${m.pending}` : ''}`}
      data-id={m.id}
    >
      {context && <div className="msg-context">{context}</div>}
      {m.pinned && (
        <div className="msg-pin-note">
          <Icon name="pin" size={12} /> Pinned
        </div>
      )}
      <div className="msg-row">
        <div className="msg-gutter">
          {compact ? (
            <span className="msg-time-hover" title={fullLabel(m.createdAt)}>
              {timeLabel(m.createdAt).replace(/\s?[AP]M$/i, '')}
            </span>
          ) : (
            <ProfileHover userId={m.userId}>
              <button type="button" className="avatar-btn" onClick={showProfile} aria-label={`View ${authorName}'s profile`} disabled={m.authorDeleted}>
                {m.app ? (
                  <AppIcon emoji={m.app.iconOverride ?? m.app.iconEmoji} color={m.app.iconColor} size={36} />
                ) : (
                  <Avatar name={m.authorDeleted ? '?' : (author?.displayName ?? 'Unknown')} url={author?.avatarUrl} id={m.userId} size={36} />
                )}
              </button>
            </ProfileHover>
          )}
        </div>
        <div className="msg-main">
          {!inThread && <ReplyContext m={m} />}
          {!compact && (
            <div className="msg-head">
              <ProfileHover userId={m.userId}>
                <button type="button" className={`msg-author${m.authorDeleted ? ' deleted' : ''}`} onClick={showProfile} disabled={m.authorDeleted}>
                  {authorName}
                </button>
              </ProfileHover>
              {(author?.role === 'owner' || author?.role === 'admin') && !author.isBot && <span className="tag role">{author.role === 'owner' ? 'Owner' : 'Admin'}</span>}
              {author?.role === 'guest' && (author.isClient ? <ClientTag member={author} /> : <span className="tag">Guest</span>)}
              {author?.isBot && <span className="tag">App</span>}
              {author?.statusEmoji && (
                <span className="msg-status" title={author.statusText}>
                  {author.statusEmoji}
                </span>
              )}
              <time className="msg-time" dateTime={m.createdAt} title={fullLabel(m.createdAt)}>
                {timeLabel(m.createdAt)}
              </time>
              {isEditing && <IntentLabel m={m} />}
            </div>
          )}
          {m.intent && !isEditing ? (
            <div className={`intent-card ${m.intent.kind} ${m.intent.closedAt ? 'closed' : ''}`}>
              <IntentCardHead m={m} />
              <div className="intent-card-body">{content}</div>
              <IntentPanel m={m} onChange={onChange} interactive={interactive} />
              <ReceiptsLine m={m} />
            </div>
          ) : (
            content
          )}
          {soloImage !== null && soloImage >= 0 && <Lightbox images={imagesOf([m])} index={soloImage} onIndex={setSoloImage} onClose={() => setSoloImage(null)} />}
          {m.reactions.length > 0 && (
            <div className="reactions">
              {m.reactions.map((r) => {
                const mine = r.userIds.includes(me.userId);
                const names = r.userIds.map((u) => (u === me.userId ? 'You' : memberMap.get(u)?.displayName ?? 'Someone')).join(', ');
                return (
                  <button
                    key={r.emoji}
                    type="button"
                    className={`reaction ${mine ? 'mine' : ''}`}
                    data-tooltip={`${names} reacted with ${emojiLabel(r.emoji)}`}
                    aria-label={`${emojiLabel(r.emoji)}, ${r.userIds.length} ${r.userIds.length === 1 ? 'reaction' : 'reactions'}${mine ? ' including you' : ''}`}
                    aria-pressed={mine}
                    disabled={!canReact}
                    onClick={() => react(r.emoji)}
                  >
                    <EmojiGlyph value={r.emoji} /> <span>{r.userIds.length}</span>
                  </button>
                );
              })}
              {canReact && (
                <button
                  ref={rowPickerBtn}
                  type="button"
                  className="reaction add"
                  aria-label="Add reaction"
                  data-tooltip="Add reaction"
                  aria-expanded={picker === 'row'}
                  onClick={() => setPickerFrom((p) => (p ? null : 'row'))}
                >
                  <Icon name="emojiAdd" size={16} />
                </button>
              )}
            </div>
          )}
          <PendingStatus m={m} />
          {!isEditing && !m.intent && <ReceiptsLine m={m} />}
          {author?.isBot && <ReminderActions messageId={m.id} />}
          {canThread && m.replyCount > 0 && (
            <button type="button" className="thread-chip" onClick={() => onOpenThread!(m)}>
              <span className="thread-chip-avatars" aria-hidden>
                {replyIds.map((id) => (
                  <Avatar key={id} name={memberMap.get(id)?.displayName ?? '?'} url={memberMap.get(id)?.avatarUrl} id={id} size={20} />
                ))}
              </span>
              <span className="thread-chip-count">
                {m.replyCount} {m.replyCount === 1 ? 'reply' : 'replies'}
              </span>
              {m.lastReplyAt && <span className="thread-chip-last">Last reply {agoLabel(m.lastReplyAt)}</span>}
              <span className="thread-chip-view">View thread</span>
              <Icon name="chevronRight" size={14} className="thread-chip-arrow" />
            </button>
          )}
        </div>
      </div>
      {!isEditing && !m.pending && (
        // v2: a small inline cluster at the end of the hovered post (no floating quick-reaction bar).
        <div className="msg-actions" role="toolbar" aria-label="Message actions">
          {canReact && (
            <button
              ref={pickerBtn}
              type="button"
              className="msg-act"
              aria-label="Add reaction"
              data-tooltip="Add reaction"
              aria-expanded={picker === 'bar'}
              onClick={() => setPickerFrom((p) => (p ? null : 'bar'))}
            >
              <Icon name="emojiAdd" size={16} />
            </button>
          )}
          {canThread && (
            <button type="button" className="msg-act" aria-label="Reply in thread" data-tooltip="Reply in thread" onClick={() => onOpenThread!(m)}>
              <Icon name="message" size={16} />
            </button>
          )}
          <button ref={moreBtn} type="button" className="msg-act" aria-label="More actions" data-tooltip="More actions" aria-haspopup="menu" aria-expanded={more} onClick={() => setMore((o) => !o)}>
            <Icon name="moreH" size={16} />
          </button>
        </div>
      )}
      {picker && <EmojiPicker anchor={picker === 'row' ? rowPickerBtn : pickerBtn} title="Add reaction" onPick={react} onClose={() => setPickerFrom(null)} />}
      {more && <MenuPopup anchor={moreBtn} items={moreItems} label="More actions" align="end" width={250} onClose={() => setMore(false)} />}
      {remind.dialog}
      {sharing && (
        // Dialogs live on <body>; keep their events away from click handlers around the message (search results).
        <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <ShareModal message={m} onClose={() => setSharing(false)} />
        </div>
      )}
      {confirmDelete && (
        <div onClick={(e) => e.stopPropagation()}>
          <ConfirmDialog title="Delete message?" confirmLabel="Delete" danger onConfirm={del} onClose={() => setConfirmDelete(false)}>
            This removes the message for everyone. It can't be undone.
          </ConfirmDialog>
        </div>
      )}
    </div>
  );
}
