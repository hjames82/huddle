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
  type Channel,
  type FormatKind,
  type Member,
  type MessageMetaInput,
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
import { GifButton } from './Gif';
import { ClipButton } from './Clips';
import { WorkflowShortcutsButton } from './workflows/WorkflowShortcuts';
import { EmojiGlyph } from './Emoji';
import { confirmBroadcast } from '../lib/broadcast';
import { fileBadge } from '../lib/files';
import { Icon } from './ui/Icon';
import { useConfirm } from './ui/Confirm';
import { ChannelGlyph } from './shell/ChannelGlyph';
import { useComposerActions } from './actions/ComposerActions';
import { ComposerPlusMenu } from './collab/CollabEmbeds';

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
  onSend: (body: string, attachmentIds: string[], meta?: MessageMetaInput) => Promise<void>;
  /** After `/leave` succeeds. */
  onLeft?: () => void;
  /** ArrowUp in an empty composer edits your last message. */
  onEditLast?: () => void;
  autoFocus?: boolean;
  initial?: { text: string; picked: Map<string, string> };
  onCancel?: () => void;
  submitLabel?: string;
  allowFiles?: boolean;
  /** 'thread' is the slimmer reply box; formatting starts hidden there. */
  variant?: 'main' | 'thread';
  /** Extra control in the bottom bar (the thread's "Also send to #channel"). */
  barExtra?: ReactNode;
}

const FMT_KEY = 'huddle.composer.formatting';
function readFmt(variant: string) {
  try {
    const v = localStorage.getItem(`${FMT_KEY}.${variant}`);
    return v === null ? false : v === '1'; // v2: formatting row starts hidden (Aa toggles it)
  } catch {
    return false;
  }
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
  variant = 'main',
  barExtra,
}: Props) {
  const { wid, members, workspace, channels, me } = useWorkspace();
  const { socket } = useSocket();
  const { groups } = usePeople();
  const dir = useChannelDirectory();
  const emoji = useEmoji();
  const ask = useConfirm();
  const [text, setText] = useState(() => decodeChannelLinks(initial?.text ?? '', dir.nameOf));
  const picked = useRef(new Map<string, string>(initial?.picked ?? []));
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const [progress, setProgress] = useState<{ name: string; pct: number } | null>(null);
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
  const editMode = !!onCancel;
  const [showFmt, setShowFmt] = useState(() => (editMode ? false : readFmt(variant)));
  const toggleFmt = () =>
    setShowFmt((v) => {
      try {
        if (!editMode) localStorage.setItem(`${FMT_KEY}.${variant}`, v ? '0' : '1');
      } catch {
        /* private mode */
      }
      return !v;
    });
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
    // Grow with the text up to the CSS max-height (smaller while a phone keyboard is open), then
    // scroll inside — keeping the caret line in view (resetting the height loses scrollTop).
    const keep = el.scrollTop;
    const max = parseFloat(getComputedStyle(el).maxHeight) || 240;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, max) + 'px';
    el.scrollTop = keep;
    if (el.scrollHeight > el.clientHeight && document.activeElement === el && el.selectionEnd === el.value.length) el.scrollTop = el.scrollHeight;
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
        .map((c) => ({ key: c.id, icon: <ChannelGlyph channel={channels.find((x) => x.id === c.id) ?? (c as unknown as Channel)} size={18} />, label: c.name, sub: c.topic, insert: `#${c.name}` }));
    }
    const custom = emoji.custom
      .filter((c) => c.name.includes(q))
      .slice(0, 4)
      .map((c) => ({ key: c.id, icon: <EmojiGlyph value={`:${c.name}:`} />, label: `:${c.name}:`, insert: `:${c.name}:` }));
    const std = searchEmoji(q, 8).map((e) => ({ key: e.emoji, icon: e.emoji, label: `:${e.names[0]}:`, insert: e.emoji }));
    return [...custom, ...std].slice(0, 8);
  }, [auto, dir.channels, emoji.custom, channels]);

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

  /** The @ button: type an @ at the caret (with a space before it if needed) to open the people list. */
  function startMention() {
    const el = ta.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const before = text.slice(0, start);
    const ins = (before && !/\s$/.test(before) ? ' ' : '') + '@';
    const next = before + ins + text.slice(end);
    pendingCaret.current = start + ins.length;
    setText(next);
    updateMention(next, start + ins.length);
  }
  /** The / button: start a slash command in an empty composer. */
  function startCommand() {
    pendingCaret.current = 1;
    setText('/');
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
        // scale: streamed upload with progress (large files no longer look stuck).
        setProgress({ name: f.name, pct: 0 });
        const r = await api.uploadFileProgress(wid, form, (sent, total) => total && setProgress({ name: f.name, pct: Math.min(100, Math.round((sent / total) * 100)) }));
        setFiles((l) => [...l, r.attachment]);
      } catch (e) {
        setError(errMsg(e));
      } finally {
        setUploading((n) => n - 1);
        setProgress(null);
      }
    }
  }

  /** What's typed → stored markup: `<@user>`, `<@&group>` and `<#channel>` tokens. */
  const encodeBody = () => encodeChannelLinks(encodeGroupMentions(encodeMentions(text.trim(), picked.current), groups), dir.channels);
  // Intent tags, assignees, read receipts and respectful delivery (not for the inline edit composer).
  const act = useComposerActions({ channelId, enabled: !editMode, encode: encodeBody, text });

  async function submit() {
    const { body, meta } = act.enabled ? act.finalize(encodeBody()) : { body: encodeBody(), meta: undefined };
    if ((!body && files.length === 0) || sending || uploading) return;
    setSending(true);
    try {
      if (files.length === 0 && !meta?.intent && extras.isCommand(body)) {
        const r = await extras.runCommand(body);
        if (r.clear) {
          setText('');
          picked.current = new Map();
        }
        if (r.left) onLeft?.();
        return;
      }
      if (!(await confirmBroadcast(body, channels.find((c) => c.id === channelId), me.role, workspace.settings, ask))) return;
      await onSend(body, files.map((f) => f.id), meta);
      setText('');
      setFiles([]);
      picked.current = new Map();
      act.reset();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setSending(false);
      ta.current?.focus();
    }
  }

  async function scheduleSend(at: Date) {
    const { body, meta } = act.finalize(encodeBody());
    if (!body && files.length === 0) return;
    setError(null);
    try {
      await extras.schedule(at, body, files.map((f) => f.id), meta);
      setText('');
      setFiles([]);
      picked.current = new Map();
      act.reset();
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

  if (disabled)
    return (
      <div className="composer disabled" role="note">
        <Icon name="lock" size={14} /> {disabled}
      </div>
    );

  const empty = !text.trim() && files.length === 0;
  const canSend = !sending && uploading === 0 && !empty;

  return (
    <div
      className={`composer ${editMode ? 'edit' : ''} ${variant}`}
      onDragOver={(e) => canUpload && e.preventDefault()}
      onDrop={(e) => {
        if (!canUpload) return;
        e.preventDefault();
        if (e.dataTransfer.files.length) upload(e.dataTransfer.files);
      }}
    >
      {extras.menu}
      {!extras.menu && !autoOpen && mention && suggestions.length > 0 && (
        <ul className="mention-menu" role="listbox" aria-label="People and groups">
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
                  <Avatar name={sg.m.displayName} url={sg.m.avatarUrl} id={sg.m.userId} size={20} />
                  <span className="mm-name">{sg.m.displayName}</span>
                  <span className="muted">{sg.m.title || sg.m.email}</span>
                </>
              ) : (
                <>
                  <span className="group-icon" aria-hidden>
                    <Icon name="users" size={14} />
                  </span>
                  <span className="mm-name">@{sg.g.handle}</span>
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
              <span className="mm-name">{it.label}</span>
              {it.sub && <span className="muted">{it.sub}</span>}
            </li>
          ))}
        </ul>
      )}
      {act.delivery(scheduleSend, submit, !canSend)}
      <div className="composer-box">
        {act.chip}
        {showFmt && <FormatToolbar onFormat={format} linkOpen={linkOpen} setLinkOpen={setLinkOpen} />}
        {!showFmt && linkOpen && <FormatToolbar onFormat={format} linkOpen={linkOpen} setLinkOpen={setLinkOpen} linkOnly />}
        {(files.length > 0 || uploading > 0) && (
          <div className="composer-files">
            {files.map((f) => {
              const b = fileBadge(f.filename, f.mimeType);
              return (
                <span key={f.id} className="composer-file">
                  <span className="file-tile sm" style={{ background: b.color }} aria-hidden>
                    {b.label}
                  </span>
                  <span className="composer-file-text">
                    <span className="att-name">{f.filename}</span>
                    <span className="att-meta">{formatSize(f.size)}</span>
                  </span>
                  <button type="button" className="composer-file-x" aria-label={`Remove ${f.filename}`} onClick={() => setFiles((l) => l.filter((x) => x.id !== f.id))}>
                    <Icon name="close" size={12} strokeWidth={2.6} />
                  </button>
                </span>
              );
            })}
            {uploading > 0 && (
              <span className="composer-file uploading upload-progress" role="progressbar" aria-label={`Uploading ${progress?.name ?? 'file'}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress?.pct ?? 0}>
                <span className="upload-progress-label">
                  Uploading{progress ? ` ${progress.name}` : '…'} {progress ? `${progress.pct}%` : ''}
                </span>
                <span className="upload-progress-bar" style={{ ['--pct' as string]: `${progress?.pct ?? 0}%` }} />
              </span>
            )}
          </div>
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
        <div className="composer-bar">
          {/* collab: + menu (upload, create a poll / canvas / list); edits keep the plain attach button */}
          {!editMode && <ComposerPlusMenu channelId={channelId} parentId={parentId} canUpload={canUpload} onUpload={() => fileInput.current?.click()} />}
          {canUpload && (
            <>
              {editMode && (
                <button type="button" className="cb-btn attach" aria-label="Attach a file" data-tooltip="Attach a file" onClick={() => fileInput.current?.click()}>
                  <Icon name="plus" size={16} strokeWidth={2.2} />
                </button>
              )}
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
          <button
            type="button"
            className={`cb-btn aa ${showFmt ? 'on' : ''}`}
            aria-label={showFmt ? 'Hide formatting' : 'Show formatting'}
            aria-pressed={showFmt}
            data-tooltip={showFmt ? 'Hide formatting' : 'Show formatting'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={toggleFmt}
          >
            Aa
          </button>
          <button
            ref={emojiBtn}
            type="button"
            className="cb-btn"
            aria-label="Insert emoji"
            data-tooltip="Emoji"
            aria-expanded={picker}
            onClick={() => setPicker((p) => !p)}
          >
            <Icon name="emoji" size={16} />
          </button>
          {!editMode && <GifButton channelId={channelId} parentId={parentId} />}
          {canUpload && !editMode && <ClipButton onRecorded={(f) => upload([f])} />}
          {variant === 'main' && !editMode && <WorkflowShortcutsButton channelId={channelId} variant="composer" />}
          {variant === 'main' && (
            <button type="button" className="cb-btn" aria-label="Mention someone" data-tooltip="Mention someone" onMouseDown={(e) => e.preventDefault()} onClick={startMention}>
              <Icon name="at" size={16} />
            </button>
          )}
          {variant === 'main' && extras.enabled && (
            <button
              type="button"
              className="cb-btn"
              aria-label="Slash commands"
              data-tooltip={text ? 'Commands start a new message' : 'Slash commands'}
              disabled={!!text}
              onMouseDown={(e) => e.preventDefault()}
              onClick={startCommand}
            >
              <Icon name="slash" size={16} />
            </button>
          )}
          {act.button}
          {barExtra}
          <div className="grow" />
          {picker && <EmojiPicker anchor={emojiBtn} onPick={insertEmoji} onClose={() => setPicker(false)} title="Insert emoji" />}
          {editMode ? (
            <>
              <button type="button" className="btn sm" onClick={onCancel}>
                Cancel
              </button>
              <button type="button" className="btn sm primary" onClick={submit} disabled={!canSend}>
                {submitLabel}
              </button>
            </>
          ) : (
            <div className={`send-split ${canSend ? 'ready' : ''}`}>
              <button type="button" className="send-btn" onClick={submit} disabled={!canSend} aria-label={uploading ? 'Uploading…' : `${submitLabel} now`} data-tooltip={uploading ? 'Uploading…' : submitLabel}>
                <Icon name="sendFill" size={16} />
              </button>
              {extras.enabled && (
                <>
                  <span className="send-sep" aria-hidden />
                  <ScheduleButton tz={extras.tz} disabled={!canSend || text.trim().startsWith('/')} onSchedule={scheduleSend} />
                </>
              )}
            </div>
          )}
        </div>
      </div>
      {error && (
        <div className="composer-error" role="alert">
          {error}
        </div>
      )}
      {act.picker}
      {notice && (
        <div className="composer-notice" role="status">
          <Icon name="clock" size={14} /> {notice}
        </div>
      )}
    </div>
  );
}
