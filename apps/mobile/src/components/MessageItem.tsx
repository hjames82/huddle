import React, { useEffect, useState } from 'react';
import { Image, Linking, Pressable, StyleSheet, View } from 'react-native';
import { router } from 'expo-router';
import { DELETED_USER_NAME, fileKind, mediaKind, type Attachment, type Member, type Message } from '@huddle/shared';
import { DeletedMessageRow } from './HardenBits';
import { api } from '../api';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { relative, timeOf } from '../time';
import { Text } from '../ui/Text';
import { Icon } from '../ui/Icon';
import { Avatar, Tag } from '../ui/primitives';
import { MessageBody } from './MessageBody';
import { MessageRefs, ReplyContext } from './MessageRefs';
import { ReminderActions } from './CommandBits';
import { LinkPreviewCards } from '../composer/LinkPreviewCards';
import { ImageViewer } from '../composer/ImageViewer';
import { EmojiGlyph } from '../composer/EmojiGlyph';
import { useCustomEmoji } from '../composer/customEmoji';
import { IntentCard, ReceiptsLine } from '../actions';
import { GifView } from './GiphyBits';
import { HuddleCard } from '../huddles/ui';
import { MediaAttachment } from '../huddles/clips';
import { AppAvatar, AppBlocks } from './AppBlocks';
import { CollabEmbeds } from '../collab';
import { EditedLabel } from '../chan';
import { PendingStatus } from '../polish/outbox';
import { useFileKey } from '../useFileKey';

const IMAGE_RE = /^image\/(png|jpe?g|gif|webp)$/;

interface Props {
  message: Message;
  members: Record<string, Member>;
  meId: string;
  /** Hide avatar/name when the previous message is from the same person within 5 minutes. */
  compact: boolean;
  showThreadSummary?: boolean;
  reactionsEnabled: boolean;
  onLongPress: (m: Message) => void;
  onToggleReaction: (m: Message, emoji: string) => void;
  onAddReaction?: (m: Message) => void;
  onOpenThread?: (m: Message) => void;
}

export function formatSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Coloured tile with the file type (PDF, DOC, ZIP…), as on the file cards. */
export function FileTile({ filename, mimeType, size = 40 }: { filename: string; mimeType: string; size?: number }) {
  const kind = fileKind(mimeType, filename);
  const ext = (/\.([a-z0-9]{1,4})$/i.exec(filename)?.[1] ?? (kind === 'other' ? 'FILE' : kind)).toUpperCase();
  const bg = kind === 'pdf' ? '#E5484D' : kind === 'doc' ? '#1D4ED8' : kind === 'image' ? '#0E7C86' : '#616061';
  return (
    <View style={{ width: size, height: size, borderRadius: Math.round(size / 5), backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ color: '#FFFFFF', fontSize: Math.round(size * 0.27), fontWeight: '900' }}>{ext}</Text>
    </View>
  );
}

function AttachmentView({ a, onOpenImage }: { a: Attachment; onOpenImage: () => void }) {
  const t = useTheme();
  useFileKey(); // scale: re-signed when the file key rotates
  const url = api.fileUrl(a);
  if (IMAGE_RE.test(a.mimeType)) {
    return (
      <Pressable onPress={onOpenImage} accessibilityRole="imagebutton" accessibilityLabel={`View ${a.filename}`}>
        <Image source={{ uri: url }} style={[s.image, { backgroundColor: t.surface, borderColor: t.border }]} resizeMode="cover" accessibilityLabel={a.filename} />
      </Pressable>
    );
  }
  const kind = fileKind(a.mimeType, a.filename);
  const typeLabel = kind === 'pdf' ? 'PDF' : kind === 'doc' ? 'Document' : (/\.([a-z0-9]+)$/i.exec(a.filename)?.[1]?.toUpperCase() ?? 'File');
  return (
    <Pressable
      onPress={() => Linking.openURL(url)}
      accessibilityRole="link"
      accessibilityLabel={`${a.filename}, ${typeLabel}, ${formatSize(a.size)}. Open`}
      style={({ pressed }) => [s.file, { borderColor: t.line, backgroundColor: pressed ? t.chip : t.surface }]}
    >
      <FileTile filename={a.filename} mimeType={a.mimeType} />
      <View style={{ flex: 1 }}>
        <Text numberOfLines={1} style={{ fontSize: 15, fontWeight: '700' }}>
          {a.filename}
        </Text>
        <Text style={{ color: t.muted, fontSize: 13 }}>
          {typeLabel} · {formatSize(a.size)}
        </Text>
      </View>
    </Pressable>
  );
}

/** Who replied to a thread (cached per root + reply count, so rows don't refetch). */
const participants = new Map<string, { count: number; ids: string[] }>();
function useParticipants(m: Message) {
  const { state } = useStore();
  const loaded = state.threads[m.id];
  const cached = participants.get(m.id);
  const [ids, setIds] = useState<string[]>(cached?.count === m.replyCount ? cached.ids : []);
  const fromStore = loaded?.loaded ? [...new Set(loaded.replies.map((r) => r.userId))].reverse() : null;
  useEffect(() => {
    if (fromStore || !m.replyCount) return;
    const c = participants.get(m.id);
    if (c && c.count === m.replyCount) return setIds(c.ids);
    let live = true;
    api
      .getThread(m.workspaceId, m.id)
      .then((r) => {
        const list = [...new Set(r.replies.map((x) => x.userId))].reverse();
        participants.set(m.id, { count: m.replyCount, ids: list });
        if (live) setIds(list);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [m.id, m.replyCount, !!fromStore]); // eslint-disable-line react-hooks/exhaustive-deps
  return (fromStore ?? ids).slice(0, 4);
}

function ThreadSummary({ m, members, onPress }: { m: Message; members: Record<string, Member>; onPress: () => void }) {
  const t = useTheme();
  const ids = useParticipants(m);
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="link"
      accessibilityLabel={`${m.replyCount} ${m.replyCount === 1 ? 'reply' : 'replies'}${m.lastReplyAt ? `, last ${relative(m.lastReplyAt)}` : ''}. Open thread`}
      style={({ pressed }) => [s.thread, { borderColor: t.line }, pressed && { backgroundColor: t.chip }]}
      hitSlop={6}
    >
      {ids.length ? (
        <View style={{ flexDirection: 'row', paddingLeft: 6 }}>
          {ids.map((id) => (
            <View key={id} style={{ marginLeft: -6, borderRadius: 11, borderWidth: 1.5, borderColor: t.bg }}>
              <Avatar name={members[id]?.displayName ?? '?'} url={members[id]?.avatarUrl} size={20} />
            </View>
          ))}
        </View>
      ) : null}
      <Text style={{ color: t.accentInk, fontSize: 13, fontWeight: '800' }}>
        {m.replyCount} {m.replyCount === 1 ? 'reply' : 'replies'}
      </Text>
      {m.lastReplyAt ? (
        <Text style={{ color: t.muted, fontSize: 13 }} numberOfLines={1}>
          {relative(m.lastReplyAt)}
        </Text>
      ) : null}
    </Pressable>
  );
}

/** "3 replies" link in an action card's footer. */
function ThreadLink({ m, onPress }: { m: Message; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable onPress={onPress} accessibilityRole="link" accessibilityLabel={`${m.replyCount} ${m.replyCount === 1 ? 'reply' : 'replies'}. Open thread`} hitSlop={8}>
      <Text style={{ color: t.accentInk, fontSize: 12, fontWeight: '800' }}>
        {m.replyCount} {m.replyCount === 1 ? 'reply' : 'replies'}
      </Text>
    </Pressable>
  );
}

export const MessageItem = React.memo(function MessageItem(p: Props) {
  const t = useTheme();
  const m = p.message;
  const author = p.members[m.userId];
  const name = m.authorDeleted ? DELETED_USER_NAME : m.app?.username || author?.displayName || m.app?.name || 'Unknown'; // harden + apps
  const custom = useCustomEmoji(m.workspaceId);
  const images = m.attachments.filter((a) => IMAGE_RE.test(a.mimeType));
  const [viewing, setViewing] = useState<number | null>(null);
  const avatar = t.avatarSize;
  const openProfile = () => !m.authorDeleted && router.push(`/profile/${m.userId}`);
  const threadInCard = !!m.intent && !!p.showThreadSummary && m.replyCount > 0;
  const content = (
    <>
      {m.huddleId ? (
        <HuddleCard message={m} />
      ) : m.blocks?.length ? (
        <AppBlocks blocks={m.blocks} workspaceId={m.workspaceId} messageId={m.id} members={p.members} meId={p.meId} />
      ) : m.body && !m.poll ? (
        <MessageBody body={m.body} members={p.members} meId={p.meId} workspaceId={m.workspaceId} />
      ) : null}
      {m.editedAt ? <EditedLabel m={m} /> : null}
      <PendingStatus m={m} />
      {m.gif ? <GifView gif={m.gif} /> : null}
      <MessageRefs message={m} members={p.members} />
      <CollabEmbeds m={m} />
    </>
  );
  // harden (P0-9): a deleted message kept because it has replies.
  if (m.deleted) return <DeletedMessageRow replyCount={m.replyCount} onOpenThread={p.onOpenThread ? () => p.onOpenThread!(m) : undefined} />;
  return (
    <Pressable
      onLongPress={m.pending ? undefined : () => p.onLongPress(m)}
      delayLongPress={300}
      accessibilityHint={m.pending ? undefined : 'Long-press for actions'}
      style={({ pressed }) => [
        s.row,
        { paddingTop: p.compact ? 2 : t.msgPad, paddingBottom: p.compact ? 2 : t.msgPad, gap: 10 },
        m.pinned && { backgroundColor: t.warningBg },
        pressed && { backgroundColor: t.surface },
        m.pending === 'sending' && { opacity: 0.6 },
      ]}
    >
      <View style={{ width: avatar }}>
        {p.compact ? null : (
          <Pressable onPress={openProfile} disabled={m.authorDeleted} accessibilityRole="button" accessibilityLabel={`View ${name}'s profile`}>
            {m.app ? <AppAvatar emoji={m.app.iconOverride ?? m.app.iconEmoji} color={m.app.iconColor} size={avatar} /> : <Avatar name={name} url={author?.avatarUrl} size={avatar} />}
          </Pressable>
        )}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        {p.showThreadSummary ? <ReplyContext message={m} /> : null}
        {m.pinned ? (
          <View style={s.pinned}>
            <Icon name="map-pin" size={12} color={t.muted} />
            <Text style={{ color: t.muted, fontSize: 12 }}>Pinned</Text>
          </View>
        ) : null}
        {!p.compact ? (
          <View style={s.header}>
            <Text style={{ fontWeight: '800', fontSize: 15, flexShrink: 1 }} numberOfLines={1} onPress={openProfile} accessibilityRole="link">
              {name}
            </Text>
            {author?.statusEmoji ? <Text style={{ fontSize: 14 }}>{author.statusEmoji}</Text> : null}
            {author?.role === 'owner' ? <Tag label="Owner" /> : author?.role === 'admin' ? <Tag label="Admin" /> : null}
            {author?.role === 'guest' ? <Tag label="Guest" /> : null}
            {author?.isBot ? <Tag label="App" /> : null}
            <Text style={{ color: t.muted, fontSize: 12 }}>{timeOf(m.createdAt)}</Text>
          </View>
        ) : null}
        {m.intent ? (
          <IntentCard m={m} footerRight={threadInCard ? <ThreadLink m={m} onPress={() => p.onOpenThread?.(m)} /> : undefined}>
            {content}
          </IntentCard>
        ) : (
          <>
            {content}
            <ReceiptsLine m={m} />
          </>
        )}
        {author?.isBot ? <ReminderActions messageId={m.id} /> : null}
        {m.previews?.length ? <LinkPreviewCards message={m} /> : null}
        {m.attachments.map((a) =>
          !IMAGE_RE.test(a.mimeType) && mediaKind(a) ? (
            <MediaAttachment key={a.id} a={a} />
          ) : (
            <AttachmentView key={a.id} a={a} onOpenImage={() => setViewing(images.findIndex((x) => x.id === a.id))} />
          ),
        )}
        {images.length > 0 ? <ImageViewer images={images} index={viewing} onClose={() => setViewing(null)} /> : null}
        {m.reactions.length > 0 ? (
          <View style={s.reactions}>
            {m.reactions.map((r) => {
              const mine = r.userIds.includes(p.meId);
              const who = r.userIds.map((id) => (id === p.meId ? 'you' : p.members[id]?.displayName ?? 'someone'));
              return (
                <Pressable
                  key={r.emoji}
                  disabled={!p.reactionsEnabled}
                  onPress={() => p.onToggleReaction(m, r.emoji)}
                  accessibilityRole="button"
                  accessibilityLabel={`${r.emoji}, ${r.userIds.length} ${r.userIds.length === 1 ? 'reaction' : 'reactions'}${mine ? ' including you' : ''}: ${who.join(', ')}`}
                  accessibilityState={{ selected: mine }}
                  style={({ pressed }) => [
                    s.reaction,
                    mine ? { borderColor: t.ownReactionBorder, backgroundColor: t.ownReactionBg } : { borderColor: t.line, backgroundColor: pressed ? t.chip : t.bg },
                  ]}
                >
                  <EmojiGlyph value={r.emoji} size={14} custom={custom.byName} />
                  <Text style={{ color: mine ? t.ownReactionText : t.text, fontSize: 12, fontWeight: '700' }}>{r.userIds.length}</Text>
                </Pressable>
              );
            })}
            {p.reactionsEnabled && p.onAddReaction ? (
              <Pressable
                onPress={() => p.onAddReaction!(m)}
                accessibilityRole="button"
                accessibilityLabel="Add reaction"
                style={[s.reaction, { borderColor: t.line, backgroundColor: t.bg, paddingHorizontal: 9 }]}
              >
                <Icon name="smile" size={16} color={t.muted} />
                <Icon name="plus" size={10} color={t.muted} style={{ marginLeft: -4, marginTop: -8 }} />
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {p.showThreadSummary && m.replyCount > 0 && !threadInCard ? <ThreadSummary m={m} members={p.members} onPress={() => p.onOpenThread?.(m)} /> : null}
      </View>
    </Pressable>
  );
});

const s = StyleSheet.create({
  row: { flexDirection: 'row', paddingHorizontal: 16 },
  header: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 1 },
  pinned: { flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 2 },
  reactions: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 6, gap: 6 },
  reaction: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 28, borderWidth: 1, borderRadius: 14, paddingHorizontal: 10 },
  image: { width: 240, height: 170, borderRadius: 14, marginTop: 6, borderWidth: StyleSheet.hairlineWidth },
  file: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderRadius: 14, paddingVertical: 10, paddingHorizontal: 12, marginTop: 6, maxWidth: 340 },
  thread: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8, alignSelf: 'flex-start', minHeight: 30, paddingVertical: 3, paddingLeft: 6, paddingRight: 12, borderRadius: 999, borderWidth: 1 },
});
