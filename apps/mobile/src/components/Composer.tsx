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
import { ConnectionNotice, sendQueued } from '../polish/outbox';
import { PollSheet } from '../polish/PollSheet';
import { usePeople } from '../people';
import { Avatar } from './ui';
import { CommandMenu, ScheduleSheet, scheduledNotice, useComposerExtras } from './composerExtras';
import { FileTile } from './MessageItem';
import { Icon } from '../ui/Icon';
import { ChannelIcon } from '../ui/ChannelIcon';
import { FormatBar } from '../composer/FormatBar';
import { EmojiPickerSheet } from '../composer/EmojiPickerSheet';
import { GifComposerButton } from './GiphyBits';
import { EmojiGlyph } from '../composer/EmojiGlyph';
import { noteEmojiUsed, useCustomEmoji } from '../composer/customEmoji';
import { useChannelDirectory } from '../composer/channelDirectory';
import { confirmBroadcast } from '../broadcast';
import { useComposerActions } from '../actions';
import { ClipRecorderSheet } from '../huddles/clips';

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
  const [pollOpen, setPollOpen] = useState(false); // polish: poll creation
  const [cursor, setCursor] = useState(0);
  const [selStart, setSelStart] = useState(0);
  /** A selection to apply once after a programmatic edit (formatting, autocomplete). */
  const [forcedSel, setForcedSel] = useState<{ start: number; end: number } | undefined>(undefined);
  const [formatOpen, setFormatOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState<string | null>(null);
  const dir = useChannelDirectory();
  const custom = useCustomEmoji(ws.id);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [sending, setSending] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [clipOpen, setClipOpen] = useState(false); // huddles: Clips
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
        .map((c) => ({ key: c.id, icon: <ChannelIcon channel={c} size={20} />, label: c.name, sub: c.topic, insert: `#${c.name}` }));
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

  function format(kind: FormatKind) {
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
  // Intent tags, read receipts and respectful delivery (not while editing).
  const encodedNow = useMemo(() => (text.trim() ? encodeBody() : ''), [text, state.members, groups, dir.channels]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = useComposerActions({ channel, body: encodedNow, enabled: !editing });

  async function submit() {
    const { body, meta } = editing ? { body: encodeBody(), meta: undefined } : act.finalize(encodeBody());
    if (!body && files.length === 0) return;
    setSending(true);
    setNotice(null);
    try {
      if (!editing && files.length === 0 && !meta?.intent && extras.isCommand(body)) {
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
        // polish: shows at once as "Sending…", posts in the background, "Not sent · Retry" on failure.
        const joining = !channel.isMember;
        sendQueued(actions.dispatch, ws.id, state.user!.id, { channelId: channel.id, body, parentId, attachmentIds, alsoInChannel: !!(parentId && alsoInChannel), meta }, (message) => {
          if (joining) actions.refreshChannels().catch(() => {});
          onSent?.(message);
        });
        act.reset();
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
    const { body, meta } = act.finalize(encodeBody());
    if (!body && files.length === 0) return;
    try {
      await extras.schedule(at, body, files.map((f) => f.id), meta);
      setText('');
      setFiles([]);
      act.reset();
      setNotice(`${scheduledNotice(at)} · see Drafts & sent`);
    } catch (e) {
      Alert.alert('Could not schedule', errorMessage(e));
    }
  }

  function insertAt() {
    const before = text.slice(0, selStart);
    const pre = before && !/\s$/.test(before) ? ' ' : '';
    const ins = `${pre}@`;
    const pos = selStart + ins.length;
    setEdit({ value: before + ins + text.slice(cursor), start: pos, end: pos });
    input.current?.focus();
  }

  const canSchedule = extras.enabled && canSend && !text.trim().startsWith('/');

  return (
    <View style={s.wrap}>
      <ConnectionNotice />
      {/* One popover at a time: / commands, then @mentions, then #channel / :emoji:. */}
      {!slashOpen && suggestions.length > 0 ? (
        <View style={[s.suggest, { backgroundColor: t.card, borderColor: t.line }]} accessibilityRole="menu">
          {suggestions.map((sg) => (
            <Pressable
              key={sg.key}
              onPress={() => pickSuggestion(sg.insert)}
              accessibilityRole="menuitem"
              accessibilityLabel={sg.label}
              style={({ pressed }) => [s.suggestRow, pressed && { backgroundColor: t.surface }]}
            >
              <Avatar name={sg.label.replace('@', '')} url={state.members[sg.key]?.avatarUrl} size={24} />
              <Text style={{ marginLeft: 10, fontWeight: '700', fontSize: 15 }}>{sg.label}</Text>
              <Text numberOfLines={1} style={{ color: t.muted, marginLeft: 8, flex: 1, fontSize: 13 }}>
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
        <View style={s.notice} accessibilityLiveRegion="polite">
          <Icon name="clock" size={14} color={t.success} />
          <Text style={{ color: t.success, fontSize: 13, fontWeight: '700' }}>{notice}</Text>
        </View>
      ) : null}
      {!slashOpen && autoItems.length > 0 ? (
        <View style={[s.suggest, { backgroundColor: t.card, borderColor: t.line }]} accessibilityRole="menu">
          {autoItems.map((sg) => (
            <Pressable
              key={sg.key}
              onPress={() => pickAuto(sg.insert)}
              accessibilityRole="menuitem"
              accessibilityLabel={sg.label}
              style={({ pressed }) => [s.suggestRow, pressed && { backgroundColor: t.surface }]}
            >
              <View style={{ width: 26, alignItems: 'center' }}>{sg.icon}</View>
              <Text style={{ marginLeft: 8, fontWeight: '700', fontSize: 15 }}>{sg.label}</Text>
              <Text numberOfLines={1} style={{ color: t.muted, marginLeft: 8, flex: 1, fontSize: 13 }}>
                {sg.sub}
              </Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {editing ? (
        <View style={[s.editBar, { backgroundColor: t.warningBg }]}>
          <Icon name="edit-2" size={14} color={t.text} />
          <Text style={{ fontWeight: '700', flex: 1, fontSize: 14 }}>Editing message</Text>
          <Pressable
            onPress={() => {
              setText('');
              onDoneEditing();
            }}
            accessibilityRole="button"
            hitSlop={10}
          >
            <Text style={{ color: t.link, fontWeight: '700', fontSize: 14 }}>Cancel</Text>
          </Pressable>
        </View>
      ) : null}
      {act.delivery(scheduleSend, submit)}
      {formatOpen ? <FormatBar onPress={format} /> : null}
      {linkUrl !== null ? (
        <View style={[s.linkRow, { borderColor: t.borderStrong, backgroundColor: t.card }]}>
          <Icon name="link" size={16} color={t.muted} />
          <TextInput
            autoFocus
            value={linkUrl}
            onChangeText={setLinkUrl}
            onSubmitEditing={addLink}
            placeholder="Paste a link"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="done"
            style={{ flex: 1, fontSize: 15, paddingVertical: 8 }}
            accessibilityLabel="Link address"
          />
          <Pressable onPress={addLink} accessibilityRole="button" accessibilityLabel={linkUrl.trim() ? 'Add link' : 'Cancel'} hitSlop={8}>
            <Text style={{ color: t.link, fontWeight: '700' }}>{linkUrl.trim() ? 'Add' : 'Cancel'}</Text>
          </Pressable>
        </View>
      ) : null}
      {/* v2: floating rounded composer with a circular accent Send. */}
      <View style={[s.box, { backgroundColor: t.field, borderColor: t.line, shadowColor: t.shadow, shadowOpacity: t.dark ? 0.4 : 0.07 }]}>
      {files.length > 0 || uploading ? (
        <ScrollView horizontal style={{ marginBottom: 6, marginTop: 4, flexGrow: 0 }} contentContainerStyle={{ gap: 8, alignItems: 'center' }} keyboardShouldPersistTaps="handled">
          {files.map((f) => (
            <View key={f.id} style={[s.file, { backgroundColor: t.surface, borderColor: t.line }]}>
              <FileTile filename={f.filename} mimeType={f.mimeType} size={28} />
              <Text numberOfLines={1} style={{ maxWidth: 140, fontSize: 14, fontWeight: '700' }}>
                {f.filename}
              </Text>
              <Pressable onPress={() => setFiles((x) => x.filter((y) => y.id !== f.id))} accessibilityRole="button" accessibilityLabel={`Remove ${f.filename}`} hitSlop={10}>
                <Icon name="x" size={16} color={t.muted} />
              </Pressable>
            </View>
          ))}
          {uploading ? <ActivityIndicator color={t.accentInk} /> : null}
        </ScrollView>
      ) : null}
      {act.chips}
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
        placeholder={placeholder}
        accessibilityLabel={placeholder}
        multiline
        style={s.input}
      />
      <View style={s.toolbar}>
        {!editing ? (
          <Pressable
            onPress={() => setAttachOpen(true)}
            style={({ pressed }) => [s.attach, { backgroundColor: pressed ? t.navActive : t.chip }]}
            accessibilityRole="button"
            accessibilityLabel={uploadsOn ? 'Attach or create a poll' : 'Create a poll'}
          >
            <Icon name="plus" size={18} color={t.muted} />
          </Pressable>
        ) : null}
        <Pressable
          onPress={() => setFormatOpen((v) => !v)}
          accessibilityRole="button"
          accessibilityLabel="Formatting"
          accessibilityState={{ expanded: formatOpen }}
          style={({ pressed }) => [s.tool, (pressed || formatOpen) && { backgroundColor: t.chip }]}
        >
          <Text style={{ color: formatOpen ? t.text : t.muted, fontSize: 15, fontWeight: '700', textDecorationLine: 'underline' }}>Aa</Text>
        </Pressable>
        <Pressable onPress={() => setEmojiOpen(true)} accessibilityRole="button" accessibilityLabel="Emoji" style={({ pressed }) => [s.tool, pressed && { backgroundColor: t.chip }]}>
          <Icon name="smile" size={20} color={t.muted} />
        </Pressable>
        {!editing ? <GifComposerButton channelId={channel.id} parentId={parentId} onSent={onSent} /> : null}
        <Pressable onPress={insertAt} accessibilityRole="button" accessibilityLabel="Mention someone" style={({ pressed }) => [s.tool, pressed && { backgroundColor: t.chip }]}>
          <Icon name="at-sign" size={20} color={t.muted} />
        </Pressable>
        {act.button}
        <View style={{ flex: 1 }} />
        <Pressable
          onPress={submit}
          onLongPress={canSchedule ? () => setScheduleOpen(true) : undefined}
          delayLongPress={350}
          disabled={!canSend}
          style={({ pressed }) => [s.send, { backgroundColor: canSend ? t.accent : t.chip, opacity: pressed ? 0.85 : 1, transform: [{ scale: pressed ? 0.94 : 1 }] }]}
          accessibilityRole="button"
          accessibilityLabel={editing ? 'Save edit' : 'Send'}
          accessibilityHint={canSchedule ? 'Long-press to schedule' : undefined}
          accessibilityState={{ disabled: !canSend, busy: sending }}
        >
          {sending ? (
            <ActivityIndicator color={t.onAccent} />
          ) : editing ? (
            <Icon name="check" size={18} color={canSend ? t.onAccent : t.faint} />
          ) : (
            <SendGlyph color={canSend ? t.onAccent : t.faint} />
          )}
        </Pressable>
      </View>
      </View>
      {act.sheets}
      <EmojiPickerSheet visible={emojiOpen} onClose={() => setEmojiOpen(false)} onPick={insertEmoji} />
      <ScheduleSheet visible={scheduleOpen} onClose={() => setScheduleOpen(false)} tz={extras.tz} onSchedule={scheduleSend} />
      <ActionSheet
        visible={attachOpen}
        onClose={() => setAttachOpen(false)}
        title={uploadsOn ? `Add (files up to ${ws.settings.maxFileSizeMb} MB)` : 'Add'}
        actions={[
          ...(uploadsOn
            ? [
                { label: 'Photo library', icon: 'image' as const, onPress: () => void pickPhoto() },
                { label: 'File', icon: 'file' as const, onPress: () => void pickFile() },
                { label: 'Record a clip', icon: 'video' as const, onPress: () => setClipOpen(true) },
              ]
            : []),
          { label: 'Create a poll', icon: 'bar-chart-2' as const, onPress: () => setPollOpen(true) },
        ]}
      />
      <PollSheet visible={pollOpen} onClose={() => setPollOpen(false)} channelId={channel.id} parentId={parentId} />
      <ClipRecorderSheet visible={clipOpen} onClose={() => setClipOpen(false)} onRecorded={(c) => void addFiles([c])} />
    </View>
  );
}

/** Up arrow in the round Send button (v2 mockup). */
function SendGlyph({ color }: { color: string }) {
  return <Icon name="arrow-up" size={20} color={color} />;
}

const s = StyleSheet.create({
  wrap: { paddingHorizontal: 10, paddingTop: 6, paddingBottom: 6 },
  box: {
    borderWidth: 1,
    borderRadius: 24,
    paddingLeft: 8,
    paddingRight: 6,
    paddingTop: 4,
    paddingBottom: 6,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 3,
  },
  input: { fontSize: 16, lineHeight: 22, paddingHorizontal: 8, paddingTop: 8, paddingBottom: 6, minHeight: 36, maxHeight: 140 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  attach: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  tool: { minWidth: 34, height: 34, borderRadius: 17, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  send: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  suggest: { borderWidth: 1, borderRadius: 16, marginBottom: 8, overflow: 'hidden' },
  suggestRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, minHeight: 44 },
  file: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 14, paddingLeft: 6, paddingRight: 10, height: 40 },
  editBar: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 6 },
  linkRow: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 14, paddingHorizontal: 10, marginBottom: 6 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 4, paddingBottom: 6 },
});
