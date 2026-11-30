import React, { useEffect, useState } from 'react';
import { Alert, Image, Linking, Pressable, View } from 'react-native';
import { Text } from '../ui/Text';
import { router } from 'expo-router';
import {
  canDeleteFile,
  detectTimeZone,
  fileKind,
  highlightRuns,
  isPreviewableImage,
  localTimeLabel,
  timeZoneDiffLabel,
  type FileItem,
  type Member,
} from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { relative } from '../time';
import { Icon } from '../ui/Icon';
import { FileTile } from './MessageItem';
import { useFileKey } from '../useFileKey';

export function useNow(ms = 30_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** "3:42 PM local time" (+ "· 5 hours ahead of you" with detail). */
export function localTimeText(tz: string | null | undefined, now: Date, detail = false): string | null {
  if (!tz) return null;
  const base = `${localTimeLabel(tz, now)} local time`;
  return detail ? `${base} · ${timeZoneDiffLabel(tz, detectTimeZone() ?? 'UTC', now)}` : base;
}

export function Highlighted({ text, terms, style }: { text: string; terms: string[]; style?: object }) {
  const t = useTheme();
  return (
    <Text style={style}>
      {highlightRuns(text, terms).map((r, i) =>
        r.hit ? (
          <Text key={i} style={{ backgroundColor: t.mention, color: t.mentionText, fontWeight: '700' }}>
            {r.text}
          </Text>
        ) : (
          <Text key={i}>{r.text}</Text>
        ),
      )}
    </Text>
  );
}

function size(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** One file in the Files screen / search: tap to preview, long-press for actions. */
export function FileRow({ file: f, terms = [], onDeleted }: { file: FileItem; terms?: string[]; onDeleted: (id: string) => void }) {
  const t = useTheme();
  const { state } = useStore();
  const ws = state.workspace!;
  const meId = state.user?.id ?? '';
  const a = f.attachment;
  useFileKey(); // scale
  const url = api.fileUrl(a);
  const uploader = f.uploaderId ? state.members[f.uploaderId] : undefined;
  const where = f.channelKind === 'public' || f.channelKind === 'private' ? `#${f.channelName}` : 'Direct message';

  function open() {
    Linking.openURL(url).catch(() => {});
  }
  function jump() {
    router.push(f.parentId ? `/thread/${f.parentId}` : `/channel/${f.channelId}`);
  }
  function remove() {
    Alert.alert(`Delete ${a.filename}?`, 'It will be removed from the conversation for everyone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await api.deleteFile(ws.id, a.id);
            onDeleted(a.id);
          } catch (e) {
            Alert.alert('Could not delete', errorMessage(e));
          }
        },
      },
    ]);
  }
  function more() {
    const buttons: { text: string; onPress?: () => void; style?: 'cancel' | 'destructive' }[] = [
      { text: 'Open / download', onPress: open },
      { text: 'Jump to message', onPress: jump },
    ];
    if (canDeleteFile(ws.role, meId, f)) buttons.push({ text: 'Delete file', style: 'destructive', onPress: remove });
    buttons.push({ text: 'Cancel', style: 'cancel' });
    Alert.alert(a.filename, undefined, buttons);
  }

  return (
    <Pressable onPress={open} onLongPress={more} style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10, backgroundColor: pressed ? t.surface : 'transparent' }]}>
      <View style={{ width: 48, height: 48, borderRadius: 8, backgroundColor: t.surface, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', marginRight: 12 }}>
        {isPreviewableImage(a.mimeType) ? <Image source={{ uri: url }} style={{ width: 48, height: 48 }} accessibilityLabel={a.filename} /> : <FileTile filename={a.filename} mimeType={a.mimeType} size={44} />}
      </View>
      <View style={{ flex: 1 }}>
        <Highlighted text={a.filename} terms={terms} style={{ color: t.text, fontWeight: '700', fontSize: 15 }} />
        <Text numberOfLines={1} style={{ color: t.muted, fontSize: 13, marginTop: 2 }}>
          {uploader?.userId === meId ? 'You' : uploader?.displayName ?? 'Someone'} · {where} · {relative(f.createdAt)} · {size(a.size)}
        </Text>
      </View>
      <Pressable onPress={more} hitSlop={10} accessibilityLabel={`More actions for ${a.filename}`} style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
        <Icon name="more-horizontal" size={20} color={t.muted} />
      </Pressable>
    </Pressable>
  );
}

export function memberSubtitle(m: Member) {
  return [m.pronouns, m.title || m.email].filter(Boolean).join(' · ');
}
