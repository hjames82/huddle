import React, { useMemo } from 'react';
import { Image, Platform, StyleSheet, View } from 'react-native';
import { Text } from '../ui/Text';
import { router } from 'expo-router';
import { emojiByName, parseMessage, type Block, type Inline, type Member } from '@huddle/shared';
import { useTheme } from '../theme';
import { openLink } from '../threads';
import { usePeople } from '../people';
import { customEmojiUri, useCustomEmoji } from '../composer/customEmoji';
import { useChannelDirectory } from '../composer/channelDirectory';
import { KeywordText } from '../KeywordText';
import { useFileKey } from '../useFileKey';

const mono = Platform.select({ ios: 'Menlo', default: 'monospace' });

/**
 * Renders the shared Slack-style markup: blocks (paragraphs, lists, quotes, code) made of inline
 * segments (bold, italic, strike, code, links, mentions, @groups, #channels, emoji) as native Text.
 * Message permalinks open in the app (see `openLink`); mentions open profiles.
 */
export function MessageBody({ body, members, meId, workspaceId }: { body: string; members: Record<string, Member>; meId?: string; workspaceId?: string }) {
  const t = useTheme();
  const blocks = useMemo(() => parseMessage(body), [body]);
  // External stores only (no app-store subscription), so memoised message rows stay cheap.
  const custom = useCustomEmoji(workspaceId);
  useFileKey(); // scale: custom emoji images are signed URLs
  const { groupMap } = usePeople();
  const base = { color: t.text, fontSize: 16, lineHeight: 23 };

  const inline = (list: Inline[]): React.ReactNode =>
    list.map((s, i) => {
      switch (s.type) {
        case 'text':
          return <KeywordText key={i} text={s.text} />;
        case 'br':
          return <Text key={i}>{'\n'}</Text>;
        case 'bold':
          return (
            <Text key={i} style={{ fontWeight: '900' }}>
              {inline(s.children)}
            </Text>
          );
        case 'italic':
          return (
            <Text key={i} style={{ fontStyle: 'italic' }}>
              {inline(s.children)}
            </Text>
          );
        case 'strike':
          return (
            <Text key={i} style={{ textDecorationLine: 'line-through', color: t.muted }}>
              {inline(s.children)}
            </Text>
          );
        case 'code':
          return (
            <Text key={i} style={{ fontFamily: mono, backgroundColor: t.code, color: t.codeText, fontSize: 14 }}>
              {`\u00A0${s.text}\u00A0`}
            </Text>
          );
        case 'link':
          return (
            <Text key={i} style={{ color: t.link }} onPress={() => openLink(s.url)} accessibilityRole="link">
              {s.label ?? s.url}
            </Text>
          );
        case 'mention': {
          const mine = s.userId === meId;
          return (
            <Text
              key={i}
              onPress={() => router.push(`/profile/${s.userId}`)}
              accessibilityRole="link"
              style={{ color: mine ? t.mentionText : t.link, backgroundColor: mine ? t.mention : t.ownReactionBg, fontWeight: '700' }}
            >
              @{members[s.userId]?.displayName ?? 'unknown'}
            </Text>
          );
        }
        case 'group': {
          const g = groupMap[s.groupId];
          const mine = !!meId && !!g?.memberIds.includes(meId);
          return (
            <Text
              key={i}
              onPress={g ? () => router.push(`/group/${g.id}`) : undefined}
              style={{ color: mine ? t.mentionText : t.link, backgroundColor: mine ? t.mention : t.ownReactionBg, fontWeight: '700' }}
            >
              @{g?.handle ?? 'unknown-group'}
            </Text>
          );
        }
        case 'broadcast':
          return (
            <Text key={i} style={{ color: t.mentionText, backgroundColor: t.mention, fontWeight: '700' }}>
              {s.text}
            </Text>
          );
        case 'channel':
          return <ChannelLink key={i} id={s.channelId} />;
        case 'emoji': {
          const c = custom.byName.get(s.name);
          if (c) return <Image key={i} source={{ uri: customEmojiUri(c) }} style={{ width: 20, height: 20 }} accessibilityLabel={`:${s.name}:`} />;
          return <Text key={i}>{emojiByName(s.name) ?? `:${s.name}:`}</Text>;
        }
      }
    });

  const block = (b: Block, i: number): React.ReactNode => {
    switch (b.type) {
      case 'paragraph':
        return (
          <Text key={i} style={base} selectable>
            {inline(b.children)}
          </Text>
        );
      case 'code':
        return (
          <View key={i} style={[s.code, { backgroundColor: t.code, borderColor: t.border }]}>
            <Text style={{ fontFamily: mono, fontSize: 13, lineHeight: 19, color: t.text }} selectable>
              {b.text}
            </Text>
          </View>
        );
      case 'quote':
        return (
          <View key={i} style={[s.quote, { borderLeftColor: t.borderStrong }]}>
            {b.children.map(block)}
          </View>
        );
      case 'list':
        return (
          <View key={i} style={s.list}>
            {b.items.map((it, j) => (
              <View key={j} style={s.li}>
                <Text style={[base, s.marker, { color: t.muted }]}>{b.ordered ? `${b.start + j}.` : '•'}</Text>
                <Text style={[base, { flex: 1 }]} selectable>
                  {inline(it)}
                </Text>
              </View>
            ))}
          </View>
        );
    }
  };

  return <View style={s.wrap}>{blocks.map(block)}</View>;
}

/** `<#id>` as a tappable #name, or #private-channel when the viewer can't see it. */
function ChannelLink({ id }: { id: string }) {
  const t = useTheme();
  const name = useChannelDirectory(true).nameOf(id);
  return name ? (
    <Text style={{ color: t.link, backgroundColor: t.ownReactionBg, fontWeight: '700' }} onPress={() => router.push(`/channel/${id}`)} accessibilityRole="link">
      #{name}
    </Text>
  ) : (
    <Text style={{ color: t.muted, backgroundColor: t.surface }}>#private-channel</Text>
  );
}

const s = StyleSheet.create({
  wrap: { gap: 4 },
  code: { borderWidth: 1, borderRadius: 6, padding: 10 },
  quote: { borderLeftWidth: 4, paddingLeft: 12, gap: 4 },
  list: { gap: 2 },
  li: { flexDirection: 'row' },
  marker: { minWidth: 22, paddingRight: 4, textAlign: 'right' },
});
