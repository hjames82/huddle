import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '../ui/Text';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import {
  activeChannelQuery,
  activeEmojiQuery,
  applyFormat,
  decodeChannelLinks,
  decodeGroupMentions,
  encodeChannelLinks,
  encodeGroupMentions,
  replaceTrigger,
  searchEmoji,
  type Attachment,
  type Channel,
  type FormatKind,
  type Message,
} from '@huddle/shared';
import { api, errorMessage } from '../api';
import { useStore } from '../store';
import { useTheme } from '../theme';
import { activeMentionQuery, fromEditable, toEditable } from '../mentions';
import { ActionSheet } from './ActionSheet';
import { usePeople } from '../people';
import { Avatar } from './ui';
import { CommandMenu, ScheduleControl, scheduledNotice, useComposerExtras } from './composerExtras';
import { FormatBar } from '../composer/FormatBar';
import { EmojiPickerSheet } from '../composer/EmojiPickerSheet';
import { EmojiGlyph } from '../composer/EmojiGlyph';
import { noteEmojiUsed, useCustomEmoji } from '../composer/customEmoji';
import { useChannelDirectory } from '../composer/channelDirectory';
import { confirmBroadcast } from '../broadcast';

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
  const [selStart, setSelStart] = useState(0);
  /** A selection to apply once after a programmatic edit (formatting, autocomplete). */
  const [forcedSel, setForcedSel] = useState<{ start: number; end: number } | undefined>(undefined);
  const [focused, setFocused] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  const dir = useChannelDirectory();
  const custom = useCustomEmoji(ws.id);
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
      setText(decodeChannelLinks(toEditable(decodeGroupMentions(editing.body, groupMap), state.members), dir.nameOf));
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

  // `#channel` and `:emoji:` autocomplete (only when no @mention is being typed).
  const cq = mq ? null : activeChannelQuery(text, cursor);
  const eq = mq || cq ? null : activeEmojiQuery(text, cursor);
  const autoItems = useMemo(() => {
    if (cq) {
      return dir.channels
        .filter((c) => c.name.includes(cq.query))
        .sort((a, b) => Number(!a.name.startsWith(cq.query)) - Number(!b.name.startsWith(cq.query)))
        .slice(0, 6)
        .map((c) => ({ key: c.id, icon: <Text style={{ color: t.muted, fontSize: 16 }}>{c.kind === 'private' ? '🔒' : '#'}</Text>, label: c.name, sub: c.topic, insert: `#${c.name}` }));
    }
    if (eq) {
      const cust = custom.list
        .filter((c) => c.name.includes(eq.query))
        .slice(0, 3)
        .map((c) => ({ key: c.id, icon: <EmojiGlyph value={`:${c.name}:`} size={18} custom={custom.byName} />, label: `:${c.name}:`, sub: '', insert: `:${c.name}:` }));
      const std = searchEmoji(eq.query, 6).map((e) => ({ key: e.emoji, icon: <Text style={{ fontSize: 20 }}>{e.emoji}</Text>, label: `:${e.names[0]}:`, sub: '', insert: e.emoji }));
      return [...cust, ...std].slice(0, 6);
    }
    return [];
  }, [cq?.query, cq?.start, eq?.query, eq?.start, dir.channels, custom, t.muted]); // eslint-disable-line react-hooks/exhaustive-deps

  function setEdit(r: { value: string; start: number; end: number }) {
    setText(r.value);
    setSelStart(r.start);
    setCursor(r.end);
    setForcedSel({ start: r.start, end: r.end });
  }

  function pickAuto(insert: string) {
    const trig = cq ?? eq;
    if (!trig) return;
    if (eq) noteEmojiUsed(insert);
    setEdit(replaceTrigger(text, cursor, trig, insert));
  }

  function format(kind: FormatKind | 'emoji') {
    if (kind === 'emoji') return setEmojiOpen(true);
    if (kind === 'link') return setLinkUrl('');
    setEdit(applyFormat({ value: text, start: selStart, end: cursor }, kind));
    input.current?.focus();
  }

  function addLink() {
    if (linkUrl?.trim()) setEdit(applyFormat({ value: text, start: selStart, end: cursor }, 'link', linkUrl));
    setLinkUrl(null);
    input.current?.focus();
  }

  function insertEmoji(value: string) {
    const before = text.slice(0, selStart);
    const pre = value.startsWith(':') && before && !/\s$/.test(before) ? ' ' : '';
    const ins = pre + value;
    const pos = selStart + ins.length;
    setEdit({ value: before + ins + text.slice(cursor), start: pos, end: pos });
  }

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

  /** What's typed → stored markup: `<@user>`, `<@&group>` and `<#channel>` tokens. */
  const encodeBody = () => encodeChannelLinks(encodeGroupMentions(fromEditable(text.trim(), state.members), groups), dir.channels);

  async function submit() {
    const body = encodeBody();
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
        if (!(await confirmBroadcast(body, state.channels.find((c) => c.id === channel.id) ?? channel, ws.role, ws.settings))) return;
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

  const slashOpen = extras.items.length > 0;
  const canSend = (text.trim().length > 0 || files.length > 0) && !sending && !uploading;

  async function scheduleSend(at: Date) {
    const body = encodeBody();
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
      {/* One popover at a time: / commands, then @mentions, then #channel / :emoji:. */}
      {!slashOpen && suggestions.length > 0 ? (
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
          setEdit({ value: `/${name} `, start: name.length + 2, end: name.length + 2 });
          input.current?.focus();
        }}
      />
      {notice ? (
        <Text style={{ color: t.online, fontSize: 13, paddingHorizontal: 4, paddingBottom: 6 }} accessibilityLiveRegion="polite">
          {notice}
        </Text>
      ) : null}
      {!slashOpen && autoItems.length > 0 ? (
        <View style={[s.suggest, { backgroundColor: t.card, borderColor: t.border }]}>
          {autoItems.map((sg) => (
            <Pressable
              key={sg.key}
              onPress={() => pickAuto(sg.insert)}
              accessibilityLabel={sg.label}
              style={({ pressed }) => [s.suggestRow, pressed && { backgroundColor: t.surface }]}
            >
              <View style={{ width: 26, alignItems: 'center' }}>{sg.icon}</View>
              <Text style={{ color: t.text, marginLeft: 8, fontWeight: '600' }}>{sg.label}</Text>
              <Text numberOfLines={1} style={{ color: t.muted, marginLeft: 8, flex: 1, fontSize: 12 }}>
                {sg.sub}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {focused || text ? <FormatBar onPress={format} /> : null}
      {linkUrl !== null ? (
        <View style={[s.linkRow, { borderColor: t.border, backgroundColor: t.surface }]}>
          <TextInput
            autoFocus
            value={linkUrl}
            onChangeText={setLinkUrl}
            onSubmitEditing={addLink}
            placeholder="Paste a link"
            placeholderTextColor={t.muted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="done"
            style={{ flex: 1, color: t.text, fontSize: 15, paddingVertical: 6 }}
            accessibilityLabel="Link address"
          />
          <Pressable onPress={addLink} accessibilityLabel="Add link" hitSlop={8}>
            <Text style={{ color: t.accent, fontWeight: '700', marginLeft: 10 }}>{linkUrl.trim() ? 'Add' : 'Cancel'}</Text>
          </Pressable>
        </View>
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
            const nc = cursor >= text.length ? v.length : Math.max(0, cursor + v.length - text.length);
            setCursor(nc);
            setSelStart(nc);
            setText(v);
            if (notice) setNotice(null);
            if (v) actions.sendTyping(channel.id, parentId);
          }}
          onSelectionChange={(e) => {
            setCursor(e.nativeEvent.selection.end);
            setSelStart(e.nativeEvent.selection.start);
            if (forcedSel) setForcedSel(undefined);
          }}
          selection={forcedSel}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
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
      <EmojiPickerSheet visible={emojiOpen} onClose={() => setEmojiOpen(false)} onPick={insertEmoji} />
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
  linkRow: { flexDirection: 'row', alignItems: 'center', borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 10, marginBottom: 6 },
});
