import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  activeChannelQuery,
  activeEmojiQuery,
  applyFormat,
  decodeChannelLinks,
  encodeChannelLinks,
  encodeGroupMentions,
  formatWhen,
  replaceTrigger,
  searchEmoji,
  shortcutFormat,
  type Attachment,
  type FormatKind,
  type Member,
  type Trigger,
  type UserGroup,
} from '@huddle/shared';
import { api, errMsg } from '../lib/api';
import { encodeMentions } from '../lib/mentions';
import { formatSize } from '../lib/time';
import { useWorkspace } from '../state/workspace';
import { useSocket } from '../state/socket';
import { usePeople } from '../state/people';
import { Avatar } from './Avatar';
import { ScheduleButton, useComposerExtras } from './ComposerExtras';
import { useChannelDirectory } from '../lib/channels';
import { useEmoji } from '../state/emoji';
import { FormatToolbar } from './FormatToolbar';
import { EmojiPicker } from './EmojiPicker';
import { EmojiGlyph } from './Emoji';
import { confirmBroadcast } from '../lib/broadcast';

/** `#channel` / `:emoji:` autocomplete entries. */
interface AutoItem {
  key: string;
  icon: ReactNode;
  label: string;
  sub?: string;
  insert: string;
}

/** `@` autocomplete entries: people, then user groups. */
type Suggestion = { kind: 'member'; m: Member } | { kind: 'group'; g: UserGroup };

interface Props {
  channelId: string;
  parentId?: string;
  placeholder: string;
  disabled?: string | null;
  onSend: (body: string, attachmentIds: string[]) => Promise<void>;
  /** After `/leave` succeeds. */
  onLeft?: () => void;
  /** ArrowUp in an empty composer edits your last message. */
  onEditLast?: () => void;
  autoFocus?: boolean;
  initial?: { text: string; picked: Map<string, string> };
  onCancel?: () => void;
  submitLabel?: string;
  allowFiles?: boolean;
}

export function Composer({
  channelId,
  parentId,
  placeholder,
  disabled,
  onSend,
  onEditLast,
  autoFocus,
  initial,
  onCancel,
  submitLabel = 'Send',
  allowFiles = true,
  onLeft,
}: Props) {
  const { wid, members, workspace, channels, me } = useWorkspace();
  const { socket } = useSocket();
  const { groups } = usePeople();
  const dir = useChannelDirectory();
  const emoji = useEmoji();
  const [text, setText] = useState(() => decodeChannelLinks(initial?.text ?? '', dir.nameOf));
  const picked = useRef(new Map<string, string>(initial?.picked ?? []));
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [mention, setMention] = useState<{ query: string; start: number } | null>(null);
  const [sel, setSel] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const lastTyping = useRef(0);
  const pendingCaret = useRef<number | null>(null);
  const pendingSel = useRef<[number, number] | null>(null);
  const [auto, setAuto] = useState<(Trigger & { kind: 'channel' | 'emoji' }) | null>(null);
  const [autoSel, setAutoSel] = useState(0);
  const [linkOpen, setLinkOpen] = useState(false);
  const [picker, setPicker] = useState(false);
  const emojiBtn = useRef<HTMLButtonElement>(null);
  const canUpload = allowFiles && workspace.settings.features.fileUploads;
  // Drafts, slash commands and scheduling (not for the inline edit composer).
  const extras = useComposerExtras({ channelId, parentId, enabled: !onCancel && !initial, text, setText, picked });

  useEffect(() => {
    if (autoFocus) ta.current?.focus();
  }, [autoFocus, channelId]);

  // Place the caret after an inserted mention before the next keystroke lands.
  useLayoutEffect(() => {
    if (pendingCaret.current !== null) pendingSel.current = [pendingCaret.current, pendingCaret.current];
    pendingCaret.current = null;
    if (pendingSel.current === null || !ta.current) return;
    ta.current.focus();
    ta.current.setSelectionRange(pendingSel.current[0], pendingSel.current[1]);
    pendingSel.current = null;
  });

  // Auto-grow
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 240) + 'px';
  }, [text]);

  // People first, then user groups (e.g. @design), like Slack.
  const suggestions: Suggestion[] = useMemo(() => {
    if (!mention) return [];
    const ql = mention.query.toLowerCase();
    const people: Suggestion[] = members
      .filter((m) => !m.deactivated && (m.displayName.toLowerCase().includes(ql) || m.email.toLowerCase().startsWith(ql)))
      .slice(0, 6)
      .map((m) => ({ kind: 'member', m }));
    const gs: Suggestion[] = groups
      .filter((g) => g.handle.startsWith(ql) || g.name.toLowerCase().includes(ql))
      .slice(0, 4)
      .map((g) => ({ kind: 'group', g }));
    return [...people, ...gs].slice(0, 8);
  }, [mention, members, groups]);

  const autoItems: AutoItem[] = useMemo(() => {
    if (!auto) return [];
    const q = auto.query;
    if (auto.kind === 'channel') {
      return dir.channels
        .filter((c) => c.name.includes(q))
        .sort((a, b) => Number(!a.name.startsWith(q)) - Number(!b.name.startsWith(q)))
        .slice(0, 8)
        .map((c) => ({ key: c.id, icon: c.kind === 'private' ? '🔒' : '#', label: c.name, sub: c.topic, insert: `#${c.name}` }));
    }
    const custom = emoji.custom
      .filter((c) => c.name.includes(q))
      .slice(0, 4)
      .map((c) => ({ key: c.id, icon: <EmojiGlyph value={`:${c.name}:`} />, label: `:${c.name}:`, insert: `:${c.name}:` }));
    const std = searchEmoji(q, 8).map((e) => ({ key: e.emoji, icon: e.emoji, label: `:${e.names[0]}:`, insert: e.emoji }));
    return [...custom, ...std].slice(0, 8);
  }, [auto, dir.channels, emoji.custom]);

  const autoOpen = !!auto && autoItems.length > 0;

  function updateAuto(value: string, caret: number) {
    const c = activeChannelQuery(value, caret);
    const e = c ? null : activeEmojiQuery(value, caret);
    const next = c ? { ...c, kind: 'channel' as const } : e ? { ...e, kind: 'emoji' as const } : null;
    setAuto((prev) => {
      if (!next) return null;
      if (!prev || prev.start !== next.start || prev.kind !== next.kind) setAutoSel(0);
      return next;
    });
  }

  function pickAuto(item: AutoItem) {
    if (!auto) return;
    const caret = ta.current?.selectionStart ?? text.length;
    const r = replaceTrigger(text, caret, auto, item.insert);
    if (auto.kind === 'emoji') emoji.noteUsed(item.insert);
    pendingSel.current = [r.start, r.end];
    setText(r.value);
    setAuto(null);
  }

  function format(kind: FormatKind, url?: string) {
    const el = ta.current;
    if (!el) return;
    const r = applyFormat({ value: text, start: el.selectionStart, end: el.selectionEnd }, kind, url);
    pendingSel.current = [r.start, r.end];
    if (r.value !== text) setText(r.value);
    else {
      el.focus();
      el.setSelectionRange(r.start, r.end);
    }
  }

  function insertEmoji(value: string) {
    const el = ta.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const before = text.slice(0, start);
    // Custom emoji are `:name:` tokens and need a word boundary to render.
    const pre = value.startsWith(':') && before && !/\s$/.test(before) ? ' ' : '';
    const ins = pre + value;
    pendingCaret.current = start + ins.length;
    setText(before + ins + text.slice(end));
    setPicker(false);
  }

  function updateMention(value: string, caret: number) {
    const before = value.slice(0, caret);
    const m = /(^|\s)@([\w.-]{0,30})$/.exec(before);
    if (m) {
      setMention({ query: m[2], start: caret - m[2].length - 1 });
      setSel(0);
    } else setMention(null);
  }

  function pick(sg: Suggestion) {
    if (!mention) return;
    const caret = ta.current?.selectionStart ?? text.length;
    const insert = sg.kind === 'member' ? `@${sg.m.displayName} ` : `@${sg.g.handle} `;
    const next = text.slice(0, mention.start) + insert + text.slice(caret);
    if (sg.kind === 'member') picked.current.set(sg.m.displayName, sg.m.userId);
    pendingCaret.current = mention.start + insert.length;
    setText(next);
    setMention(null);
  }

  function onChange(v: string) {
    setText(v);
    setError(null);
    setNotice(null);
    updateMention(v, ta.current?.selectionStart ?? v.length);
    updateAuto(v, ta.current?.selectionStart ?? v.length);
    const now = Date.now();
    if (v && socket && now - lastTyping.current > 2500) {
      lastTyping.current = now;
      socket.emit('typing', { workspaceId: wid, channelId, parentId: parentId ?? null });
    }
  }

  async function upload(list: FileList | File[]) {
    for (const f of Array.from(list)) {
      if (f.size > workspace.settings.maxFileSizeMb * 1024 * 1024) {
        setError(`${f.name} is larger than ${workspace.settings.maxFileSizeMb} MB`);
        continue;
      }
      setUploading((n) => n + 1);
      try {
        const form = new FormData();
        form.append('file', f, f.name);
        const r = await api.uploadFile(wid, form);
        setFiles((l) => [...l, r.attachment]);
      } catch (e) {
        setError(errMsg(e));
      } finally {
        setUploading((n) => n - 1);
      }
    }
  }

  /** What's typed → stored markup: `<@user>`, `<@&group>` and `<#channel>` tokens. */
  const encodeBody = () => encodeChannelLinks(encodeGroupMentions(encodeMentions(text.trim(), picked.current), groups), dir.channels);

  async function submit() {
    const body = encodeBody();
    if ((!body && files.length === 0) || sending || uploading) return;
    setSending(true);
    try {
      if (files.length === 0 && extras.isCommand(body)) {
        const r = await extras.runCommand(body);
        if (r.clear) {
          setText('');
          picked.current = new Map();
        }
        if (r.left) onLeft?.();
        return;
      }
      if (!confirmBroadcast(body, channels.find((c) => c.id === channelId), me.role, workspace.settings)) return;
      await onSend(body, files.map((f) => f.id));
      setText('');
      setFiles([]);
      picked.current = new Map();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setSending(false);
      ta.current?.focus();
    }
  }

  async function scheduleSend(at: Date) {
    const body = encodeBody();
    if (!body && files.length === 0) return;
    setError(null);
    try {
      await extras.schedule(at, body, files.map((f) => f.id));
      setText('');
      setFiles([]);
      picked.current = new Map();
      setNotice(`Scheduled for ${formatWhen(at)}. Find it in Drafts & sent.`);
    } catch (e) {
      setError(errMsg(e));
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    // One popover at a time, in this order: / commands, #channel / :emoji:, @mentions.
    if (extras.onKeyDown(e)) return;
    const fmt = shortcutFormat(e);
    if (fmt) {
      e.preventDefault();
      if (fmt === 'link') setLinkOpen(true);
      else format(fmt);
      return;
    }
    if (autoOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const d = e.key === 'ArrowDown' ? 1 : -1;
        setAutoSel((s) => (s + d + autoItems.length) % autoItems.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pickAuto(autoItems[Math.min(autoSel, autoItems.length - 1)]);
        return;
      }
      if (e.key === 'Escape') {
        setAuto(null);
        return;
      }
    }
    if (mention && suggestions.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSel((s) => (s + 1) % suggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSel((s) => (s - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pick(suggestions[sel]);
        return;
      }
      if (e.key === 'Escape') {
        setMention(null);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    } else if (e.key === 'ArrowUp' && !text && onEditLast) {
      e.preventDefault();
      onEditLast();
    } else if (e.key === 'Escape' && onCancel) {
      onCancel();
    }
  }

  if (disabled) return <div className="composer disabled">{disabled}</div>;

  return (
    <div
      className="composer"
      onDragOver={(e) => canUpload && e.preventDefault()}
      onDrop={(e) => {
        if (!canUpload) return;
        e.preventDefault();
        if (e.dataTransfer.files.length) upload(e.dataTransfer.files);
      }}
    >
      {extras.menu}
      {!extras.menu && !autoOpen && mention && suggestions.length > 0 && (
        <ul className="mention-menu" role="listbox">
          {suggestions.map((sg, i) => (
            <li
              key={sg.kind === 'member' ? sg.m.userId : sg.g.id}
              role="option"
              aria-selected={i === sel}
              className={i === sel ? 'sel' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(sg);
              }}
            >
              {sg.kind === 'member' ? (
                <>
                  <Avatar name={sg.m.displayName} url={sg.m.avatarUrl} id={sg.m.userId} size={22} />
                  <span>{sg.m.displayName}</span>
                  <span className="muted">{sg.m.title || sg.m.email}</span>
                </>
              ) : (
                <>
                  <span className="group-icon" aria-hidden>
                    @
                  </span>
                  <span>@{sg.g.handle}</span>
                  <span className="muted">
                    {sg.g.name} · {sg.g.memberIds.length} {sg.g.memberIds.length === 1 ? 'person' : 'people'}
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {!extras.menu && autoOpen && auto && (
        <ul className="mention-menu" role="listbox" aria-label={auto.kind === 'channel' ? 'Channels' : 'Emoji'}>
          {autoItems.map((it, i) => (
            <li
              key={it.key}
              role="option"
              aria-selected={i === autoSel}
              className={i === autoSel ? 'sel' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                pickAuto(it);
              }}
            >
              <span className="auto-icon" aria-hidden>
                {it.icon}
              </span>
              <span>{it.label}</span>
              {it.sub && <span className="muted">{it.sub}</span>}
            </li>
          ))}
        </ul>
      )}
      <FormatToolbar onFormat={format} linkOpen={linkOpen} setLinkOpen={setLinkOpen} />
      {files.length > 0 && (
        <div className="composer-files">
          {files.map((f) => (
            <span key={f.id} className="chip">
              📎 {f.filename} <span className="muted">{formatSize(f.size)}</span>
              <button className="icon-btn sm" aria-label="Remove file" onClick={() => setFiles((l) => l.filter((x) => x.id !== f.id))}>
                ✕
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="composer-row">
        {canUpload && (
          <>
            <button className="icon-btn" title="Attach a file" aria-label="Attach a file" onClick={() => fileInput.current?.click()}>
              ＋
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files) upload(e.target.files);
                e.target.value = '';
              }}
            />
          </>
        )}
        <textarea
          ref={ta}
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          onClick={(e) => (updateMention(text, e.currentTarget.selectionStart), updateAuto(text, e.currentTarget.selectionStart))}
          onBlur={() => setAuto(null)}
          onPaste={(e) => {
            if (canUpload && e.clipboardData.files.length) {
              e.preventDefault();
              upload(e.clipboardData.files);
            }
          }}
        />
        <button
          ref={emojiBtn}
          type="button"
          className="icon-btn"
          title="Emoji"
          aria-label="Insert emoji"
          aria-expanded={picker}
          onClick={() => setPicker((p) => !p)}
        >
          ☺
        </button>
        {picker && <EmojiPicker anchor={emojiBtn} onPick={insertEmoji} onClose={() => setPicker(false)} title="Insert emoji" />}
        {onCancel && (
          <button className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button className="btn primary" onClick={submit} disabled={sending || uploading > 0 || (!text.trim() && files.length === 0)}>
          {uploading ? 'Uploading…' : submitLabel}
        </button>
        {extras.enabled && (
          <ScheduleButton tz={extras.tz} disabled={sending || uploading > 0 || (!text.trim() && files.length === 0) || text.trim().startsWith('/')} onSchedule={scheduleSend} />
        )}
      </div>
      {error && <div className="composer-error">{error}</div>}
      {notice && (
        <div className="composer-notice" role="status">
          {notice}
        </div>
      )}
      {!onCancel && (
        <div className="composer-hint">
          <b>Enter</b> to send · <b>Shift+Enter</b> new line · <b>@</b> mention · <b>#</b> channel · <b>:</b> emoji · <b>/</b> commands
        </div>
      )}
    </div>
  );
}
