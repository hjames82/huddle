import React, { useState } from 'react';
import { Image, Linking, Pressable, StyleSheet, View } from 'react-native';
import { Text } from '../ui/Text';
import { router } from 'expo-router';
import type { Attachment, Member, Message } from '@huddle/shared';
import { api, getToken } from '../api';
import { useTheme } from '../theme';
import { timeOf } from '../time';
import { Avatar } from './ui';
import { MessageBody } from './MessageBody';
import { MessageRefs, ReplyContext } from './MessageRefs';
import { ReminderActions } from './CommandBits';
import { LinkPreviewCards } from '../composer/LinkPreviewCards';
import { ImageViewer } from '../composer/ImageViewer';
import { EmojiGlyph } from '../composer/EmojiGlyph';
import { useCustomEmoji } from '../composer/customEmoji';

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
  onOpenThread?: (m: Message) => void;
}

function AttachmentView({ a, onOpenImage }: { a: Attachment; onOpenImage: () => void }) {
  const t = useTheme();
  const url = api.fileUrl(a, getToken());
  if (IMAGE_RE.test(a.mimeType)) {
    return (
      <Pressable onPress={onOpenImage} accessibilityRole="imagebutton" accessibilityLabel={`View ${a.filename}`}>
        <Image source={{ uri: url }} style={[s.image, { backgroundColor: t.surface }]} resizeMode="cover" accessibilityLabel={a.filename} />
      </Pressable>
    );
  }
  return (
    <Pressable onPress={() => Linking.openURL(url)} style={[s.file, { borderColor: t.border, backgroundColor: t.surface }]}>
      <Text style={{ fontSize: 20, marginRight: 8 }}>📄</Text>
      <View style={{ flex: 1 }}>
        <Text numberOfLines={1} style={{ color: t.text, fontWeight: '600' }}>
          {a.filename}
        </Text>
        <Text style={{ color: t.muted, fontSize: 12 }}>{formatSize(a.size)}</Text>
      </View>
    </Pressable>
  );
}

function formatSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const MessageItem = React.memo(function MessageItem(p: Props) {
  const t = useTheme();
  const m = p.message;
  const author = p.members[m.userId];
  const name = author?.displayName ?? 'Unknown';
  const custom = useCustomEmoji(m.workspaceId);
  const images = m.attachments.filter((a) => IMAGE_RE.test(a.mimeType));
  const [viewing, setViewing] = useState<number | null>(null);
  return (
    <Pressable
      onLongPress={() => p.onLongPress(m)}
      delayLongPress={300}
      style={({ pressed }) => [s.row, { paddingTop: p.compact ? 2 : 10, backgroundColor: pressed ? t.surface : m.pinned ? t.mention + '55' : 'transparent' }]}
    >
      <View style={s.gutter}>
        {p.compact ? null : (
          <Pressable onPress={() => router.push(`/profile/${m.userId}`)} accessibilityLabel={`View ${name}'s profile`}>
            <Avatar name={name} url={author?.avatarUrl} />
          </Pressable>
        )}
      </View>
      <View style={{ flex: 1 }}>
        {p.showThreadSummary ? <ReplyContext message={m} /> : null}
        {!p.compact ? (
          <View style={s.header}>
            <Text style={{ color: t.text, fontWeight: '700', fontSize: 15 }} onPress={() => router.push(`/profile/${m.userId}`)} accessibilityRole="link">
              {name}
            </Text>
            {author?.statusEmoji ? <Text style={{ marginLeft: 4 }}>{author.statusEmoji}</Text> : null}
            {author?.role === 'guest' ? <Text style={[s.tag, { color: t.muted, borderColor: t.border }]}>guest</Text> : null}
            {author?.isBot ? <Text style={[s.tag, { color: t.muted, borderColor: t.border }]}>bot</Text> : null}
            <Text style={{ color: t.muted, fontSize: 12, marginLeft: 8 }}>{timeOf(m.createdAt)}</Text>
            {m.pinned ? <Text style={{ marginLeft: 6, fontSize: 12 }}>📌</Text> : null}
          </View>
        ) : null}
        {m.body ? <MessageBody body={m.body} members={p.members} meId={p.meId} workspaceId={m.workspaceId} /> : null}
        {m.editedAt ? <Text style={{ color: t.muted, fontSize: 11 }}>(edited)</Text> : null}
        <MessageRefs message={m} members={p.members} />
        {author?.isBot ? <ReminderActions messageId={m.id} /> : null}
        {m.previews?.length ? <LinkPreviewCards message={m} /> : null}
        {m.attachments.map((a) => (
          <AttachmentView key={a.id} a={a} onOpenImage={() => setViewing(images.findIndex((x) => x.id === a.id))} />
        ))}
        {images.length > 0 ? <ImageViewer images={images} index={viewing} onClose={() => setViewing(null)} /> : null}
        {m.reactions.length > 0 ? (
          <View style={s.reactions}>
            {m.reactions.map((r) => {
              const mine = r.userIds.includes(p.meId);
              return (
                <Pressable
                  key={r.emoji}
                  disabled={!p.reactionsEnabled}
                  onPress={() => p.onToggleReaction(m, r.emoji)}
                  accessibilityLabel={`${r.emoji} ${r.userIds.length}`}
                  accessibilityState={{ selected: mine }}
                  style={[s.reaction, { borderColor: mine ? t.accent : t.border, backgroundColor: mine ? t.accentSoft : t.surface }]}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <EmojiGlyph value={r.emoji} size={13} custom={custom.byName} />
                    <Text style={{ color: t.text, fontSize: 13 }}>{r.userIds.length}</Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {p.showThreadSummary && m.replyCount > 0 ? (
          <Pressable onPress={() => p.onOpenThread?.(m)} style={{ marginTop: 4 }}>
            <Text style={{ color: t.accent, fontWeight: '600', fontSize: 13 }}>
              {m.replyCount} {m.replyCount === 1 ? 'reply' : 'replies'} →
            </Text>
          </Pressable>
        ) : null}
      </View>
    </Pressable>
  );
});

const s = StyleSheet.create({
  row: { flexDirection: 'row', paddingHorizontal: 12, paddingBottom: 2 },
  gutter: { width: 44 },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 2, flexWrap: 'wrap' },
  tag: { fontSize: 10, borderWidth: 1, borderRadius: 4, paddingHorizontal: 4, marginLeft: 6 },
  reactions: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 4, gap: 6 },
  reaction: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 8, paddingVertical: 3 },
  image: { width: 220, height: 160, borderRadius: 10, marginTop: 6 },
  file: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 10, padding: 10, marginTop: 6, maxWidth: 280 },
});
