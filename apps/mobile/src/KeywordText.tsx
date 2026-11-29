import React from 'react';
import { Text } from 'react-native';
import { keywordRuns } from '@huddle/shared';
import { useTheme } from './theme';
import { useKeywords } from './notify';

/** Message text with your highlight keywords marked (Notification preferences → My keywords). */
export function KeywordText({ text }: { text: string }) {
  const keywords = useKeywords();
  const t = useTheme();
  if (!keywords.length) return <Text>{text}</Text>;
  return (
    <Text>
      {keywordRuns(text, keywords).map((r, i) =>
        r.hit ? (
          <Text key={i} style={{ backgroundColor: t.mention, color: t.mentionText, fontWeight: '600' }}>
            {r.text}
          </Text>
        ) : (
          r.text
        ),
      )}
    </Text>
  );
}
