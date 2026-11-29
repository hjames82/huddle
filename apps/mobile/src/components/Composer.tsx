import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { decodeGroupMentions, encodeGroupMentions, type Attachment, type Channel, type Message } from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { activeMentionQuery, fromEditable, toEditable } from '../mentions';
import { ActionSheet } from './ActionSheet';
import { usePeople } from '../people';
import { Avatar } from './ui';
import { CommandMenu, ScheduleControl, scheduledNotice, useComposerExtras } from './composerExtras';

interface Props {
  channel: Channel;
  parentId?: string;
  placeholder: string;
  editing: Message | null;
  onDoneEditing: () => void;
  onSent?: (m: Message) => void;
  /** Thread replies: also send to the channel timeline. */
  alsoInChannel?: boolean;
  /** After `/leave` succeeds. */
  onLeft?: () => void;
}

interface Picked {
  uri: string;
  name: string;
  type: string;
  file?: File | null;
}

async function upload(wid: string, p: Picked): Promise<Attachment> {
  const form = new FormData();
  if (Platform.OS === 'web') {
    const blob = p.file ?? (await (await fetch(p.uri)).blob());
    form.append('file', blob, p.name);
  } else {
    // React Native's FormData accepts { uri, name, type } file descriptors.
    form.append('file', { uri: p.uri, name: p.name, type: p.type } as unknown as Blob);
  }
  const { attachment } = await api.uploadFile(wid, form);
  return attachment;
}

export function Composer({ channel, parentId, placeholder, editing, onDoneEditing, onSent, alsoInChannel, onLeft }: Props) {
  const t = useTheme();
  const { state, actions } = useStore();
  const { groups, groupMap } = usePeople();
  const ws = state.workspace!;
  const [text, setText] = useState('');
  const [cursor, setCursor] = useState(0);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const input = useRef<React.ComponentRef<typeof TextInput>>(null);
  const uploadsOn = ws.settings.features.fileUploads;
  const [notice, setNotice] = useState<string | null>(null);
  // Drafts, slash commands and scheduling (off while editing a message).
  const extras = useComposerExtras({ channelId: channel.id, parentId, enabled: !editing, text, setText });

  useEffect(() => {
    if (editing) {
      setText(toEditable(decodeGroupMentions(editing.body, groupMap), state.members));
      input.current?.focus();
    }
  }, [editing?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const mq = activeMentionQuery(text, cursor);
  const suggestions = useMemo(() => {
    if (!mq) return [];
    const people = Object.values(state.members)
      .filter((m) => !m.deactivated && m.displayName.toLowerCase().includes(mq.query))
      .slice(0, 5)
      .map((m) => ({ key: m.userId, label: m.displayName, insert: m.displayName, sub: m.title || m.email }));
    const special =
      channel.kind === 'dm' || channel.kind === 'group_dm'
        ? []
        : ['here', 'channel']
            .filter((x) => x.startsWith(mq.query))
            .map((x) => ({ key: x, label: `@${x}`, insert: x, sub: x === 'here' ? 'Notify people online' : 'Notify everyone in this channel' }));
    const gs = groups
      .filter((g) => g.handle.startsWith(mq.query) || g.name.toLowerCase().includes(mq.query))
      .slice(0, 3)
      .map((g) => ({ key: g.id, label: `@${g.handle}`, insert: g.handle, sub: `${g.name} · ${g.memberIds.length} people` }));
    return [...people, ...gs, ...special];
  }, [mq?.query, mq?.start, state.members, channel.kind, groups]); // eslint-disable-line react-hooks/exhaustive-deps

  function pickSuggestion(insert: string) {
    if (!mq) return;
    const next = `${text.slice(0, mq.start)}@${insert} ${text.slice(cursor)}`;
    setText(next);
    setCursor(mq.start + insert.length + 2);
  }

  async function addFiles(picked: Picked[]) {
    if (!picked.length) return;
    setUploading(true);
    try {
      for (const p of picked) {
        const a = await upload(ws.id, p);
        setFiles((f) => [...f, a]);
      }
    } catch (e) {
      Alert.alert('Upload failed', errorMessage(e));
    } finally {
      setUploading(false);
    }
  }

  async function pickPhoto() {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) return;
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8, allowsMultipleSelection: true, selectionLimit: 5 });
    if (r.canceled) return;
    await addFiles(
      r.assets.map((a, i) => ({
        uri: a.uri,
        name: a.fileName ?? `photo-${Date.now()}-${i}.jpg`,
        type: a.mimeType ?? 'image/jpeg',
        file: (a as { file?: File }).file ?? null,
      })),
    );
  }

  async function pickFile() {
    const r = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (r.canceled) return;
    await addFiles(
      r.assets.map((a) => ({ uri: a.uri, name: a.name, type: a.mimeType ?? 'application/octet-stream', file: a.file ?? null })),
    );
  }

  async function submit() {
    const body = encodeGroupMentions(fromEditable(text.trim(), state.members), groups);
    if (!body && files.length === 0) return;
    setSending(true);
    setNotice(null);
    try {
      if (!editing && files.length === 0 && extras.isCommand(body)) {
        const r = await extras.runCommand(body);
        if (r.clear) setText('');
        if (r.left) onLeft?.();
        return;
      }
      if (editing) {
        const { message } = await api.editMessage(ws.id, editing.id, body);
        actions.dispatch({ type: 'message', message });
        onDoneEditing();
      } else {
        const attachmentIds = files.map((f) => f.id);
        const { message } =
          parentId && alsoInChannel
            ? await api.postReply(ws.id, channel.id, { body, parentId, attachmentIds, alsoInChannel })
            : await api.postMessage(ws.id, channel.id, { body, parentId, attachmentIds });
        actions.dispatch({ type: 'message', message });
        if (!channel.isMember) actions.refreshChannels().catch(() => {});
        onSent?.(message);
      }
      setText('');
      setFiles([]);
    } catch (e) {
      Alert.alert(editing ? 'Could not edit' : 'Could not send', errorMessage(e));
    } finally {
      setSending(false);
    }
  }

  const canSend = (text.trim().length > 0 || files.length > 0) && !sending && !uploading;

  async function scheduleSend(at: Date) {
    const body = encodeGroupMentions(fromEditable(text.trim(), state.members), groups);
    if (!body && files.length === 0) return;
    try {
      await extras.schedule(at, body, files.map((f) => f.id));
      setText('');
      setFiles([]);
      setNotice(`${scheduledNotice(at)} · see Drafts & sent`);
    } catch (e) {
      Alert.alert('Could not schedule', errorMessage(e));
    }
  }

  return (
    <View style={[s.wrap, { borderTopColor: t.border, backgroundColor: t.bg }]}>
      {suggestions.length > 0 ? (
        <View style={[s.suggest, { backgroundColor: t.card, borderColor: t.border }]}>
          {suggestions.map((sg) => (
            <Pressable key={sg.key} onPress={() => pickSuggestion(sg.insert)} style={({ pressed }) => [s.suggestRow, pressed && { backgroundColor: t.surface }]}>
              <Avatar name={sg.label.replace('@', '')} size={24} />
              <Text style={{ color: t.text, marginLeft: 8, fontWeight: '600' }}>{sg.label}</Text>
              <Text numberOfLines={1} style={{ color: t.muted, marginLeft: 8, flex: 1, fontSize: 12 }}>
                {sg.sub}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <CommandMenu
        items={extras.items}
        onPick={(name) => {
          setText(`/${name} `);
          setCursor(name.length + 2);
          input.current?.focus();
        }}
      />
      {notice ? (
        <Text style={{ color: t.online, fontSize: 13, paddingHorizontal: 4, paddingBottom: 6 }} accessibilityLiveRegion="polite">
          {notice}
        </Text>
      ) : null}
      {editing ? (
        <View style={s.editBar}>
          <Text style={{ color: t.accent, fontWeight: '600', flex: 1 }}>Editing message</Text>
          <Pressable
            onPress={() => {
              setText('');
              onDoneEditing();
            }}
          >
            <Text style={{ color: t.muted }}>Cancel</Text>
          </Pressable>
        </View>
      ) : null}
      {files.length > 0 || uploading ? (
        <ScrollView horizontal style={{ marginBottom: 6 }} contentContainerStyle={{ gap: 6 }}>
          {files.map((f) => (
            <View key={f.id} style={[s.chip, { backgroundColor: t.surface, borderColor: t.border }]}>
              <Text numberOfLines={1} style={{ color: t.text, maxWidth: 140 }}>
                📎 {f.filename}
              </Text>
              <Pressable onPress={() => setFiles((x) => x.filter((y) => y.id !== f.id))} accessibilityLabel={`Remove ${f.filename}`}>
                <Text style={{ color: t.muted, marginLeft: 6 }}>✕</Text>
              </Pressable>
            </View>
          ))}
          {uploading ? <ActivityIndicator color={t.accent} /> : null}
        </ScrollView>
      ) : null}
      <View style={s.row}>
        {uploadsOn && !editing ? (
          <Pressable onPress={() => setAttachOpen(true)} style={[s.iconBtn, { backgroundColor: t.surface }]} accessibilityLabel="Attach">
            <Text style={{ color: t.text, fontSize: 20 }}>＋</Text>
          </Pressable>
        ) : null}
        <TextInput
          ref={input}
          value={text}
          onChangeText={(v) => {
            // Keep the cursor in step with typing; onSelectionChange can lag behind on some platforms.
            setCursor((c) => (c >= text.length ? v.length : Math.max(0, c + v.length - text.length)));
            setText(v);
            if (notice) setNotice(null);
            if (v) actions.sendTyping(channel.id, parentId);
          }}
          onSelectionChange={(e) => setCursor(e.nativeEvent.selection.end)}
          placeholder={placeholder}
          placeholderTextColor={t.muted}
          multiline
          style={[s.input, { color: t.text, backgroundColor: t.surface, borderColor: t.border }]}
        />
        {extras.enabled && canSend && !text.trim().startsWith('/') ? <ScheduleControl tz={extras.tz} disabled={!canSend} onSchedule={scheduleSend} /> : null}
        <Pressable
          onPress={submit}
          disabled={!canSend}
          style={[s.send, { backgroundColor: canSend ? t.accent : t.surface }]}
          accessibilityLabel={editing ? 'Save' : 'Send'}
        >
          {sending ? <ActivityIndicator color={t.accentText} /> : <Text style={{ color: canSend ? t.accentText : t.muted, fontWeight: '700' }}>{editing ? 'Save' : '↑'}</Text>}
        </Pressable>
      </View>
      <ActionSheet
        visible={attachOpen}
        onClose={() => setAttachOpen(false)}
        title={`Max ${ws.settings.maxFileSizeMb} MB per file`}
        actions={[
          { label: 'Photo library', onPress: () => void pickPhoto() },
          { label: 'File', onPress: () => void pickFile() },
        ]}
      />
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 10, paddingTop: 8, paddingBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  input: { flex: 1, borderWidth: StyleSheet.hairlineWidth, borderRadius: 18, paddingHorizontal: 14, paddingTop: 9, paddingBottom: 9, fontSize: 16, maxHeight: 140 },
  iconBtn: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  send: { minWidth: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  suggest: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, marginBottom: 8, overflow: 'hidden' },
  suggestRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, paddingVertical: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5 },
  editBar: { flexDirection: 'row', paddingHorizontal: 4, paddingBottom: 6 },
});
