import React from 'react';
import { Platform, Text } from 'react-native';
import { router } from 'expo-router';
import { parseBodyWithGroups, type Member } from '@huddle/shared';
import { useTheme } from '../theme';
import { openLink } from '../threads';
import { usePeople } from '../people';

/** Renders the shared message markup (mentions, bold, italic, code, links) as native Text. */
export function MessageBody({ body, members, meId }: { body: string; members: Record<string, Member>; meId?: string }) {
  const t = useTheme();
  const { groupMap } = usePeople();
  const segments = parseBodyWithGroups(body);
  return (
    <Text style={{ color: t.text, fontSize: 16, lineHeight: 22 }} selectable>
      {segments.map((seg, i) => {
        switch (seg.type) {
          case 'text':
            return <Text key={i}>{seg.text}</Text>;
          case 'bold':
            return (
              <Text key={i} style={{ fontWeight: '700' }}>
                {seg.text}
              </Text>
            );
          case 'italic':
            return (
              <Text key={i} style={{ fontStyle: 'italic' }}>
                {seg.text}
              </Text>
            );
          case 'code':
            return (
              <Text
                key={i}
                style={{ fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), backgroundColor: t.code, fontSize: 14 }}
              >
                {` ${seg.text} `}
              </Text>
            );
          case 'link':
            return (
              <Text key={i} style={{ color: t.accent, textDecorationLine: 'underline' }} onPress={() => openLink(seg.url)}>
                {seg.url}
              </Text>
            );
          case 'mention': {
            const mine = seg.userId === meId;
            return (
              <Text
                key={i}
                onPress={() => router.push(`/profile/${seg.userId}`)}
                accessibilityRole="link"
                style={{
                  color: mine ? t.mentionText : t.accent,
                  backgroundColor: mine ? t.mention : t.accentSoft,
                  fontWeight: '600',
                }}
              >
                @{members[seg.userId]?.displayName ?? 'unknown'}
              </Text>
            );
          }
          case 'group': {
            const g = groupMap[seg.groupId];
            const mine = !!meId && !!g?.memberIds.includes(meId);
            return (
              <Text
                key={i}
                onPress={g ? () => router.push(`/group/${g.id}`) : undefined}
                style={{ color: mine ? t.mentionText : t.online, backgroundColor: mine ? t.mention : t.surface, fontWeight: '600' }}
              >
                @{g?.handle ?? 'unknown-group'}
              </Text>
            );
          }
          case 'broadcast':
            return (
              <Text key={i} style={{ color: t.mentionText, backgroundColor: t.mention, fontWeight: '600' }}>
                {seg.text}
              </Text>
            );
        }
      })}
    </Text>
  );
}
